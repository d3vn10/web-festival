#pragma once

#include "QuintLink.h"
#include "QuintRun.h"

enum class EQuintMode : uint8 { Coop, Versus, Battle, Count };
enum class EQuintPhase : uint8 { Lobby, Loading, Playing, Count };

namespace Quint
{
	extern const TCHAR* const ModeNames[int32(EQuintMode::Count)];
	extern const TCHAR* const ModeRules[int32(EQuintMode::Count)];
	extern const TCHAR* const OpenNames[int32(EQuintOpen::Count)];

	/** An array in a message. Refuses a length that the message cannot hold, before making room for it. */
	template <typename T> struct TShortList
	{
		TArray<T>& Items;
		friend FArchive& operator<<(FArchive& Ar, TShortList List)
		{
			int32 Count = List.Items.Num();
			Ar << Count;
			if (Ar.IsLoading())
			{
				if (Ar.IsError() || Count < 0 || Count > Ar.TotalSize() - Ar.Tell()) { Ar.SetError(); return Ar; }
				List.Items.SetNum(Count);
			}
			for (T& Item : List.Items) Ar << Item;
			return Ar;
		}
	};
	template <typename T> TShortList<T> ShortList(TArray<T>& Items) { return { Items }; }
}

/** What the host decides. Every player holds a copy, so anyone can take over when the host leaves. */
struct FQuintRoom
{
	EQuintMode Mode = EQuintMode::Coop;
	EQuintOpen Open = EQuintOpen::Open;
	EQuintPhase Phase = EQuintPhase::Lobby;
	uint8 Part = 0, Level = 1; // for versus and battle; co-op players choose their own
	FString Song, Title, Artist;
	int32 Notes = 0; // in the host's chart, to spot a different version of the song
	uint32 Round = 0, Seed = 0;
	double StartAt = 0; // room time at which the song begins
	TArray<uint64> Roster; // who plays this round
	friend FArchive& operator<<(FArchive& Ar, FQuintRoom& R)
	{
		return Ar << R.Mode << R.Open << R.Phase << R.Part << R.Level << R.Song << R.Title << R.Artist << R.Notes << R.Round << R.Seed << R.StartAt << Quint::ShortList(R.Roster);
	}
};

/** What each player says about themselves. */
struct FQuintStatus
{
	bool bReady = false, bHasSong = false, bWatching = false;
	uint8 Part = 0, Level = 1;
	uint32 Loaded = 0; // the last round whose song finished loading
	uint32 Left = 0; // the last round this player dropped out of
	bool operator==(const FQuintStatus&) const = default;
	friend FArchive& operator<<(FArchive& Ar, FQuintStatus& S) { return Ar << S.bReady << S.bHasSong << S.bWatching << S.Part << S.Level << S.Loaded << S.Left; }
};

struct FQuintLive
{
	int32 Score = 0, Streak = 0, BestStreak = 0;
	float Accuracy = 1;
	uint8 Multiplier = 1, Stored = 0;
	bool bShield = false, bDone = false;
	friend FArchive& operator<<(FArchive& Ar, FQuintLive& L) { return Ar << L.Score << L.Streak << L.BestStreak << L.Accuracy << L.Multiplier << L.Stored << L.bShield << L.bDone; }
};

struct FQuintMember : FQuintPeer
{
	FQuintStatus Status;
	bool bKnown = false; // Status has arrived
	bool bMuted = false;
	double SpokeAt = -10;
};

struct FQuintStanding : FQuintPeer
{
	uint8 Part = 0, Level = 1;
	FQuintLive Live;
	bool bLeft = false;
	int32 Place = 1;
};

/** One line of the battle feed. */
struct FQuintNews
{
	uint64 From = 0, To = 0;
	EQuintPower Power = EQuintPower::Count;
	FQuintRun::EOutcome Outcome = FQuintRun::EOutcome::Landed;
	friend FArchive& operator<<(FArchive& Ar, FQuintNews& N) { return Ar << N.From << N.To << N.Power << N.Outcome; }
};

/** A player's round as the others receive it, to replay on their own screens. */
struct FQuintFeed
{
	TArray<FQuintInput> Log;
	double Until = -100; // everything up to this song time has arrived
};

/**
 * A room of players: who is here, what they play, when a round starts and how it stands.
 * The host decides the room; each player reports their own score, as in the browser game.
 */
class FQuintParty
{
public:
	explicit FQuintParty(TUniquePtr<IQuintLink> InLink) : Link(MoveTemp(InLink)) {}

	void Tick();
	void Create(EQuintMode Mode, EQuintOpen Open);
	void Leave();

	bool InRoom() const { return Link->Room() != 0; }
	bool IsHost() const { return InRoom() && Link->Owner() == MyId; }
	uint64 Me() const { return MyId; }
	FQuintMember* Find(uint64 Id) { return Members.FindByPredicate([=](const FQuintMember& M) { return M.Id == Id; }); }
	FString NameOf(uint64 Id) const;

	// Host only
	void Change(TFunctionRef<void(FQuintRoom&)> Edit);
	/** Why the round cannot start yet, or empty. */
	FString StartProblem() const;
	void StartRound();

	// This player
	void SetStatus(TFunctionRef<void(FQuintStatus&)> Edit);
	const FQuintStatus& Status() const { return Mine; }
	bool InRoster() const { return Room.Roster.Contains(MyId); }
	/** This player is expected in the current round. */
	bool ShouldPlay() const { return Room.Phase != EQuintPhase::Lobby && InRoster() && Mine.Left != Room.Round; }
	void Report(const FQuintRun& Run, double Time, bool bDone);
	/** The song time every player shares, once a round is running. */
	double RoundTime() const { return Now() - Room.StartAt; }

	// Battle
	/** Sends an ability to the current target. */
	void Attack(EQuintPower Power);
	void NextTarget();
	uint64 Target() const;
	/** Called when an opponent's ability arrives; returns what it did. */
	TFunction<FQuintRun::EOutcome(EQuintPower, uint32 Seed, EQuintPower& Stolen)> OnAttack;
	TFunction<void(EQuintPower)> OnGain;
	TFunction<void(const FQuintNews&)> OnNews;

	// Watching
	/** Asks for the round so far of everyone playing; what is already here is kept. Players get each other's without asking. */
	void Follow();
	void Unfollow();
	const FQuintFeed& Feed(uint64 Id) const { static const FQuintFeed None; const FQuintFeed* Found = Feeds.Find(Id); return Found ? *Found : None; }

	// Voice
	TFunction<void(uint64 From, const TArray<int16>&)> OnVoice;
	bool IsSpeaking(uint64 Id) const;

	/** Best first, with ties sharing a place. */
	TArray<FQuintStanding> Ranking() const;
	int32 TeamScore() const;
	bool IsRoundOver() const;

	TUniquePtr<IQuintLink> Link;
	FQuintRoom Room;
	TArray<FQuintMember> Members;
	/** Everyone who started the current or last round, including those who have gone. */
	TArray<FQuintStanding> Standings;
	/** Goes up whenever something shown on the room screen changes. */
	int32 Version = 0;

private:
	enum class EMessage : uint8 { Room, Status, Ping, Pong, Live, Attack, Gain, News, Watch, Log, Voice };

	double Now() const { return FPlatformTime::Seconds() + ClockOffset; }
	template <typename... T> void Post(uint64 To, EMessage Kind, bool bReliable, T&&... Fields);
	template <typename... T> void PostAll(EMessage Kind, bool bReliable, T&&... Fields);
	void Handle(uint64 From, const TArray<uint8>& Bytes);
	void Enter();
	void SyncMembers();
	void Publish();
	void BeginStandings();
	void RunHost();
	void SendLog(uint64 To, int32 From, double Until);
	FQuintStanding* Standing(uint64 Id) { return Standings.FindByPredicate([=](const FQuintStanding& S) { return S.Id == Id; }); }

	uint64 MyId = 0, InsideRoom = 0, Host = 0, Aim = 0;
	FQuintStatus Mine;
	EQuintMode FirstMode = EQuintMode::Coop;
	EQuintOpen FirstOpen = EQuintOpen::Open;
	double ClockOffset = 0, BestTrip = 1e9, PingAt = 0, LiveAt = 0, LogAt = 0, LoadBy = 0;
	int32 Pings = 0;
	uint32 StandingsRound = 0;

	TArray<FQuintInput> SentLog; // this player's round so far
	double LogUntil = -100;
	TMap<uint64, int32> Watchers; // other player or spectator -> how much of the log they have
	TMap<uint64, FQuintFeed> Feeds;
	uint64 StealFrom = 0;
};
