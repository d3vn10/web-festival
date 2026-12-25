#include "QuintParty.h"

#include "QuintName.h"

#include "Serialization/MemoryReader.h"
#include "Serialization/MemoryWriter.h"

const TCHAR* const Quint::ModeNames[] = { TEXT("CO-OP"), TEXT("VERSUS"), TEXT("BATTLE") };
const TCHAR* const Quint::ModeRules[] = {
	TEXT("Everyone's points add up to one team score. Each player picks a part and difficulty."),
	TEXT("Everyone plays the same chart. The highest score wins."),
	TEXT("Hit every note of a gold section to earn an ability, then use it on a rival. The highest score wins."),
};
const TCHAR* const Quint::OpenNames[] = { TEXT("OPEN"), TEXT("FRIENDS"), TEXT("INVITE ONLY") };

namespace
{
	constexpr double LoadTimeout = 45; // a player who takes longer sits the round out
	constexpr int32 LogChunk = 1500, LogLimit = 200000;
	constexpr int32 LongestMessage = 64 * 1024;
}

template <typename... T> void FQuintParty::Post(uint64 To, EMessage Kind, bool bReliable, T&&... Fields)
{
	TArray<uint8> Bytes;
	FMemoryWriter Writer(Bytes);
	Writer << Kind;
	(void)(Writer << ... << Fields);
	Link->Send(To, Bytes, bReliable);
}

template <typename... T> void FQuintParty::PostAll(EMessage Kind, bool bReliable, T&&... Fields)
{
	for (const FQuintMember& Member : Members)
	{
		if (Member.Id != MyId) Post(Member.Id, Kind, bReliable, Fields...);
	}
}

FString FQuintParty::NameOf(uint64 Id) const
{
	for (const FQuintMember& Member : Members) if (Member.Id == Id) return Member.Name;
	for (const FQuintStanding& Old : Standings) if (Old.Id == Id) return Old.Name;
	return TEXT("?");
}

// ---------------------------------------------------------------- coming and going

void FQuintParty::Create(EQuintMode Mode, EQuintOpen Open)
{
	FirstMode = Mode;
	FirstOpen = Open;
	Link->Create(Open);
}

void FQuintParty::Leave()
{
	Link->Leave();
	Enter();
}

/** Starts from scratch for the room this player is now in, if any. */
void FQuintParty::Enter()
{
	InsideRoom = Link->Room();
	Members.Reset();
	Standings.Reset();
	Watchers.Reset();
	SentLog.Reset();
	Feeds.Reset();
	Room = FQuintRoom();
	const FQuintStatus Before = Mine;
	Mine = FQuintStatus();
	Mine.Part = Before.Part;
	Mine.Level = Before.Level;
	Host = Aim = 0;
	StandingsRound = 0;
	ClockOffset = 0;
	++Version;
}

void FQuintParty::SyncMembers()
{
	TArray<FQuintPeer> Here;
	Link->Members(Here);
	for (int32 Index = Members.Num() - 1; Index >= 0; --Index)
	{
		const uint64 Id = Members[Index].Id;
		if (Here.ContainsByPredicate([=](const FQuintPeer& P) { return P.Id == Id; })) continue;
		if (FQuintStanding* Gone = Standing(Id)) Gone->bLeft |= !Gone->Live.bDone;
		Watchers.Remove(Id);
		Members.RemoveAt(Index);
		++Version;
	}
	for (const FQuintPeer& Peer : Here)
	{
		if (Find(Peer.Id)) continue;
		FQuintMember& Member = Members.AddDefaulted_GetRef();
		static_cast<FQuintPeer&>(Member) = Peer;
		if (Peer.Id == MyId) { Member.Status = Mine; Member.bKnown = true; }
		else Post(Peer.Id, EMessage::Status, true, Mine);
		if (IsHost() && Peer.Id != MyId)
		{
			Post(Peer.Id, EMessage::Room, true, Room);
			Publish();
		}
		++Version;
	}
	const uint64 Owner = Link->Owner();
	if (Owner == Host || !Owner) return;
	// A new host carries on with the copy and the clock it already has, so the others stay in step.
	const bool bFounded = !Host && Owner == MyId;
	Host = Owner;
	BestTrip = 1e9;
	Pings = 0;
	PingAt = 0;
	if (Host == MyId)
	{
		if (bFounded) { Room.Mode = FirstMode; Room.Open = FirstOpen; }
		LoadBy = FPlatformTime::Seconds() + LoadTimeout;
		Change([](FQuintRoom&) {});
	}
	++Version;
}

void FQuintParty::Tick()
{
	Link->Tick();
	MyId = Link->Me().Id;
	if (Link->Room() != InsideRoom) Enter();
	if (InRoom()) SyncMembers();
	Link->Receive([this](uint64 From, const TArray<uint8>& Bytes) { if (Find(From) && Bytes.Num() <= LongestMessage) Handle(From, Bytes); });
	if (!InRoom()) return;

	const double Local = FPlatformTime::Seconds();
	if (!IsHost() && Host && Local > PingAt)
	{
		PingAt = Local + (++Pings < 10 ? 0.2 : 3);
		double Sent = Local;
		Post(Host, EMessage::Ping, false, Sent);
	}
	if (IsHost()) RunHost();

	// For someone who joins during the round: players who left are gone, and finished ones repeat their score.
	for (FQuintStanding& Player : Standings)
	{
		if (Player.Live.bDone || Player.bLeft || Find(Player.Id)) continue;
		Player.bLeft = true;
		++Version;
	}
	if (const FQuintStanding* Self = Standing(MyId); Self && Self->Live.bDone && Room.Phase == EQuintPhase::Playing && Local > LiveAt)
	{
		LiveAt = Local + 1;
		FQuintLive Final = Self->Live;
		PostAll(EMessage::Live, false, Room.Round, Final);
	}

	TArray<uint8> Speech;
	if (Link->Capture(Speech))
	{
		PostAll(EMessage::Voice, false, Quint::ShortList(Speech));
		if (FQuintMember* Self = Find(MyId)) Self->SpokeAt = Local;
	}
}

// ---------------------------------------------------------------- the host

void FQuintParty::Change(TFunctionRef<void(FQuintRoom&)> Edit)
{
	if (!IsHost()) return;
	Edit(Room);
	PostAll(EMessage::Room, true, Room);
	BeginStandings();
	Publish();
	++Version;
}

void FQuintParty::Publish()
{
	Link->Describe(Room.Open, {
		{ TEXT("name"), Link->Me().Name },
		{ TEXT("mode"), LexToString(int32(Room.Mode)) },
		{ TEXT("song"), Room.Title.Left(80) },
		{ TEXT("live"), Room.Phase == EQuintPhase::Lobby ? TEXT("0") : TEXT("1") },
	});
}

FString FQuintParty::StartProblem() const
{
	if (Room.Phase != EQuintPhase::Lobby) return TEXT("A round is still running.");
	if (Room.Song.IsEmpty()) return TEXT("Choose a song.");
	int32 Players = 0;
	for (const FQuintMember& Member : Members)
	{
		if (Member.Status.bWatching) continue;
		++Players;
		if (Member.bKnown && !Member.Status.bHasSong) return Quint::PlainName(Member.Name) + TEXT(" does not have this song.");
		if (!Member.Status.bReady && Member.Id != MyId) return FString::Printf(TEXT("Waiting for %s."), *Quint::PlainName(Member.Name));
	}
	if (!Players) return TEXT("Everyone is watching.");
	return FString();
}

void FQuintParty::StartRound()
{
	if (!IsHost() || !StartProblem().IsEmpty()) return;
	LoadBy = FPlatformTime::Seconds() + LoadTimeout;
	Change([this](FQuintRoom& R)
	{
		R.Phase = EQuintPhase::Loading;
		++R.Round;
		R.Seed = FMath::Rand32();
		R.Roster.Reset();
		for (const FQuintMember& Member : Members) if (!Member.Status.bWatching) R.Roster.Add(Member.Id);
	});
}

void FQuintParty::RunHost()
{
	if (Room.Phase == EQuintPhase::Loading)
	{
		bool bWaiting = false;
		for (uint64 Id : Room.Roster)
		{
			const FQuintMember* Member = Find(Id);
			bWaiting |= Member && Member->Status.Loaded != Room.Round && Member->Status.Left != Room.Round;
		}
		if (bWaiting && FPlatformTime::Seconds() < LoadBy) return;
		Change([this](FQuintRoom& R)
		{
			R.Roster.RemoveAll([this](uint64 Id) { const FQuintMember* Member = Find(Id); return !Member || Member->Status.Loaded != Room.Round || Member->Status.Left == Room.Round; });
			R.Phase = R.Roster.Num() ? EQuintPhase::Playing : EQuintPhase::Lobby;
			R.StartAt = Now() + Quint::LeadIn + 0.75; // long enough for everyone to hear about it
		});
	}
	else if (Room.Phase == EQuintPhase::Playing && IsRoundOver())
	{
		Change([](FQuintRoom& R) { R.Phase = EQuintPhase::Lobby; });
	}
}

/** Lists the players of a round that has just been announced, and drops those the host left out. */
void FQuintParty::BeginStandings()
{
	if (Room.Phase == EQuintPhase::Lobby)
	{
		return;
	}
	if (StandingsRound != Room.Round)
	{
		StandingsRound = Room.Round;
		Standings.Reset();
		SentLog.Reset();
		LogUntil = -100;
		Watchers.Reset();
		Feeds.Reset();
		if (InRoster()) for (uint64 Id : Room.Roster) if (Id != MyId) Watchers.Add(Id, 0);
		Aim = 0;
		for (uint64 Id : Room.Roster)
		{
			FQuintStanding& New = Standings.AddDefaulted_GetRef();
			New.Id = Id;
			New.Name = NameOf(Id);
			const FQuintMember* Member = Find(Id);
			const bool bOwn = Member && Room.Mode == EQuintMode::Coop;
			New.Part = bOwn ? Member->Status.Part : Room.Part;
			New.Level = bOwn ? Member->Status.Level : Room.Level;
		}
		SetStatus([](FQuintStatus& S) { S.bReady = false; });
	}
	for (FQuintStanding& Player : Standings) Player.bLeft |= !Room.Roster.Contains(Player.Id);
}

bool FQuintParty::IsRoundOver() const
{
	return !Standings.ContainsByPredicate([](const FQuintStanding& S) { return !S.Live.bDone && !S.bLeft; });
}

TArray<FQuintStanding> FQuintParty::Ranking() const
{
	TArray<FQuintStanding> Out = Standings;
	Out.StableSort([](const FQuintStanding& A, const FQuintStanding& B) { return A.bLeft != B.bLeft ? B.bLeft : A.Live.Score > B.Live.Score; });
	for (int32 Index = 0; Index < Out.Num(); ++Index)
	{
		const bool bTied = Index && Out[Index].Live.Score == Out[Index - 1].Live.Score && Out[Index].bLeft == Out[Index - 1].bLeft;
		Out[Index].Place = bTied ? Out[Index - 1].Place : Index + 1;
	}
	return Out;
}

int32 FQuintParty::TeamScore() const
{
	int32 Total = 0;
	for (const FQuintStanding& Player : Standings) Total += Player.Live.Score;
	return Total;
}

// ---------------------------------------------------------------- this player

void FQuintParty::SetStatus(TFunctionRef<void(FQuintStatus&)> Edit)
{
	const FQuintStatus Before = Mine;
	Edit(Mine);
	if (Mine == Before) return;
	if (FQuintMember* Self = Find(MyId)) Self->Status = Mine;
	if (FQuintStanding* Self = Mine.Left == Room.Round ? Standing(MyId) : nullptr) Self->bLeft |= !Self->Live.bDone;
	PostAll(EMessage::Status, true, Mine);
	++Version;
}

void FQuintParty::Report(const FQuintRun& Run, double Time, bool bDone)
{
	FQuintStanding* Self = Standing(MyId);
	if (!Self || Self->Live.bDone) return;
	FQuintLive& Live = Self->Live;
	Live.Score = Run.Score;
	Live.Streak = Run.Streak;
	Live.BestStreak = Run.BestStreak;
	Live.Accuracy = float(bDone ? Run.FinalAccuracy() : Run.LiveAccuracy());
	Live.Multiplier = uint8(Run.Multiplier());
	Live.Stored = uint8(Run.Stored.Num());
	Live.bShield = Run.bShield;
	Live.bDone = bDone;

	const double Local = FPlatformTime::Seconds();
	if (bDone || Local > LiveAt)
	{
		LiveAt = Local + 0.125;
		PostAll(EMessage::Live, bDone, Room.Round, Live);
	}
	SentLog = Run.Log;
	LogUntil = Time;
	if (bDone || Local > LogAt)
	{
		LogAt = Local + 0.1;
		for (auto& Watcher : Watchers)
		{
			SendLog(Watcher.Key, Watcher.Value, Time);
			Watcher.Value = SentLog.Num();
		}
	}
	if (bDone) ++Version;
}

void FQuintParty::SendLog(uint64 To, int32 From, double Until)
{
	do
	{
		const int32 Count = FMath::Min(LogChunk, SentLog.Num() - From);
		TArray<FQuintInput> Part(SentLog.GetData() + From, Count);
		int32 First = From;
		From += Count;
		double Complete = From == SentLog.Num() ? Until : Part.Last().Time;
		Post(To, EMessage::Log, true, Room.Round, Complete, First, Quint::ShortList(Part));
	}
	while (From < SentLog.Num());
}

void FQuintParty::Follow()
{
	bool bOn = true;
	for (const FQuintStanding& Player : Standings) if (Player.Id != MyId && Find(Player.Id)) Post(Player.Id, EMessage::Watch, true, Room.Round, bOn);
}

void FQuintParty::Unfollow()
{
	bool bOn = false;
	for (const FQuintStanding& Player : Standings) if (Player.Id != MyId && Find(Player.Id)) Post(Player.Id, EMessage::Watch, true, Room.Round, bOn);
}

// ---------------------------------------------------------------- battle

uint64 FQuintParty::Target() const
{
	auto Fair = [this](const FQuintStanding& S) { return S.Id != MyId && !S.bLeft && !S.Live.bDone; };
	const TArray<FQuintStanding> Order = Ranking();
	const FQuintStanding* Chosen = Order.FindByPredicate([&](const FQuintStanding& S) { return S.Id == Aim && Fair(S); });
	if (!Chosen) Chosen = Order.FindByPredicate(Fair); // whoever leads
	return Chosen ? Chosen->Id : 0;
}

void FQuintParty::NextTarget()
{
	const uint64 Current = Target();
	const int32 At = Standings.IndexOfByPredicate([=](const FQuintStanding& S) { return S.Id == Current; });
	for (int32 Step = 1; Step <= Standings.Num(); ++Step)
	{
		const FQuintStanding& Next = Standings[(FMath::Max(At, 0) + Step) % Standings.Num()];
		if (Next.Id == MyId || Next.bLeft || Next.Live.bDone) continue;
		Aim = Next.Id;
		return;
	}
}

void FQuintParty::Attack(EQuintPower Power)
{
	const uint64 To = Target();
	if (!To) return;
	StealFrom = Power == EQuintPower::PowerSteal ? To : 0;
	uint32 Seed = FMath::Rand32();
	Post(To, EMessage::Attack, true, Room.Round, Power, Seed);
}

bool FQuintParty::IsSpeaking(uint64 Id) const
{
	const FQuintMember* Member = Members.FindByPredicate([=](const FQuintMember& M) { return M.Id == Id; });
	return Member && FPlatformTime::Seconds() - Member->SpokeAt < 0.35;
}

// ---------------------------------------------------------------- messages

/** Everything here comes from another computer: check it before using it. */
void FQuintParty::Handle(uint64 From, const TArray<uint8>& Bytes)
{
	FMemoryReader Reader(Bytes);
	EMessage Kind;
	Reader << Kind;
	FQuintMember& Sender = *Find(From);
	uint32 Round = 0;
	auto Bad = [&] { return Reader.IsError(); };
	auto Stale = [&] { return Reader.IsError() || Round != Room.Round; };
	switch (Kind)
	{
	case EMessage::Room:
	{
		FQuintRoom New;
		Reader << New;
		if (Bad() || From != Link->Owner() || New.Mode >= EQuintMode::Count || New.Open >= EQuintOpen::Count || New.Phase >= EQuintPhase::Count
			|| New.Part >= Quint::NumParts || New.Level >= Quint::NumLevels || New.Roster.Num() > IQuintLink::Seats || !FMath::IsFinite(New.StartAt)) return;
		const bool bOtherSong = New.Song != Room.Song;
		Room = New;
		if (bOtherSong) SetStatus([](FQuintStatus& S) { S.bReady = false; });
		BeginStandings();
		++Version;
		break;
	}
	case EMessage::Status:
	{
		FQuintStatus New;
		Reader << New;
		if (Bad() || New.Part >= Quint::NumParts || New.Level >= Quint::NumLevels) return;
		Sender.Status = New;
		Sender.bKnown = true;
		if (FQuintStanding* Player = New.Left == Room.Round ? Standing(From) : nullptr) Player->bLeft |= !Player->Live.bDone;
		++Version;
		break;
	}
	case EMessage::Ping:
	{
		double Sent = 0, Clock = Now();
		Reader << Sent;
		if (!Bad() && IsHost()) Post(From, EMessage::Pong, false, Sent, Clock);
		break;
	}
	case EMessage::Pong:
	{
		double Sent = 0, Theirs = 0;
		Reader << Sent << Theirs;
		const double Local = FPlatformTime::Seconds(), Trip = Local - Sent;
		if (Bad() || From != Host || !FMath::IsFinite(Theirs) || !(Trip >= 0 && Trip < 5)) return;
		// The quickest answer has the least room for error. Older ones slowly lose trust, as clocks drift.
		BestTrip += 0.0005;
		if (Trip > BestTrip) return;
		BestTrip = Trip;
		ClockOffset = Theirs + Trip / 2 - Local;
		break;
	}
	case EMessage::Live:
	{
		FQuintLive New;
		Reader << Round << New;
		FQuintStanding* Player = Standing(From);
		if (Stale() || !Player || Player->Live.bDone) return;
		New.Accuracy = FMath::IsFinite(New.Accuracy) ? FMath::Clamp(New.Accuracy, 0.f, 1.f) : 0;
		New.Multiplier = FMath::Clamp<uint8>(New.Multiplier, 1, 4);
		Player->Live = New;
		if (New.bDone) ++Version;
		break;
	}
	case EMessage::Attack:
	{
		EQuintPower Power;
		uint32 Seed = 0;
		Reader << Round << Power << Seed;
		if (Stale() || Room.Mode != EQuintMode::Battle || Room.Phase != EQuintPhase::Playing || Power >= EQuintPower::Count || Quint::Powers[int32(Power)].bSelf
			|| !Room.Roster.Contains(From) || !OnAttack) return;
		EQuintPower Stolen = EQuintPower::Count;
		FQuintNews News{ From, MyId, Power, OnAttack(Power, Seed, Stolen) };
		if (Stolen != EQuintPower::Count) Post(From, EMessage::Gain, true, Room.Round, Stolen);
		PostAll(EMessage::News, true, News);
		if (OnNews) OnNews(News);
		break;
	}
	case EMessage::Gain:
	{
		EQuintPower Power;
		Reader << Round << Power;
		if (Stale() || From != StealFrom || Power >= EQuintPower::Count) return;
		StealFrom = 0;
		if (OnGain) OnGain(Power);
		break;
	}
	case EMessage::News:
	{
		FQuintNews News;
		Reader << News;
		if (!Bad() && News.To == From && News.Power < EQuintPower::Count && News.Outcome <= FQuintRun::EOutcome::NothingToSteal && OnNews) OnNews(News);
		break;
	}
	case EMessage::Watch:
	{
		bool bOn = false;
		Reader << Round << bOn;
		if (Stale()) return;
		if (!bOn) { Watchers.Remove(From); return; }
		SendLog(From, 0, LogUntil);
		Watchers.Add(From, SentLog.Num());
		break;
	}
	case EMessage::Log:
	{
		double Until = 0;
		int32 First = 0;
		TArray<FQuintInput> Part;
		Reader << Round << Until << First << Quint::ShortList(Part);
		if (Stale() || !Standing(From) || !FMath::IsFinite(Until) || First < 0 || First > LogLimit) return;
		FQuintFeed& Watched = Feeds.FindOrAdd(From);
		// Parts can overlap when a spectator asks again, but a gap would make the replay wrong.
		if (First > Watched.Log.Num() || First + Part.Num() > LogLimit) return;
		for (int32 Index = Watched.Log.Num() - First; Index < Part.Num(); ++Index)
		{
			if (!Part[Index].IsValid() || (Watched.Log.Num() && Part[Index].Time < Watched.Log.Last().Time)) return;
			Watched.Log.Add(Part[Index]);
		}
		Watched.Until = FMath::Max(Watched.Until, Until);
		break;
	}
	case EMessage::Voice:
	{
		TArray<uint8> Speech;
		TArray<int16> Samples;
		Reader << Quint::ShortList(Speech);
		if (Bad() || Sender.bMuted || !OnVoice || !Link->Unpack(Speech, Samples)) return;
		Sender.SpokeAt = FPlatformTime::Seconds();
		OnVoice(From, Samples);
		break;
	}
	}
}
