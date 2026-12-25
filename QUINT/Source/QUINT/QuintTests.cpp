#include "Kismet/GameplayStatics.h"
#include "Misc/AutomationTest.h"
#include "Misc/FileHelper.h"
#include "Engine/GameInstance.h"
#include "QuintLibrary.h"
#include "QuintName.h"
#include "QuintParty.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags Flags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ClientContext | EAutomationTestFlags::ProductFilter;

	TArray<FQuintNote> Line(int32 Count, double Gap = 0.5)
	{
		TArray<FQuintNote> Notes;
		for (int32 Index = 0; Index < Count; ++Index) Notes.Add({ 1 + Index * Gap, 0, Index % Quint::NumPads });
		return Notes;
	}
	void Tap(FQuintRun& Run, int32 Pad, double Time)
	{
		Run.Press(Pad, Time);
		Run.Release(Pad, Time + 0.01);
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintRulesTest, "Quint.Rules", Flags)
bool FQuintRulesTest::RunTest(const FString&)
{
	constexpr int32 Expert = 3;
	auto Judge = [this](double Offset, EQuintJudgment Kind, int32 Score)
	{
		FQuintRun Run;
		Run.Begin(Line(1), Expert, 5);
		Tap(Run, 0, 1 + Offset);
		TestTrue(FString::Printf(TEXT("judgment at %.3f"), Offset), Run.Events.Num() && Run.Events.Last().Kind == Kind);
		TestEqual(FString::Printf(TEXT("score at %.3f"), Offset), Run.Score, Score);
	};
	Judge(0.054, EQuintJudgment::Perfect, 100);
	Judge(-0.054, EQuintJudgment::Perfect, 100);
	Judge(0.056, EQuintJudgment::Great, 70);
	Judge(0.101, EQuintJudgment::Good, 70);
	Judge(-0.144, EQuintJudgment::Good, 70);
	Judge(0.146, EQuintJudgment::BadInput, 0);

	{
		// 9 hits at 1x, 10 at 2x, 10 at 3x and 11 at 4x: the streak counts the note being scored.
		FQuintRun Run;
		Run.Begin(Line(40), Expert, 30);
		for (int32 Index = 0; Index < 40; ++Index) Tap(Run, Index % 5, 1 + Index * 0.5);
		TestEqual("multiplied score", Run.Score, 100 * (9 + 20 + 30 + 44));
		TestTrue("all perfect", Run.IsAllPerfect());
		TestEqual("rank", FString(Run.Rank()), FString(TEXT("S+")));
		TestTrue("round ends", Run.Advance(30.2));
	}
	{
		FQuintRun Run;
		Run.Begin(Line(3), Expert, 5);
		Tap(Run, 0, 1);
		Run.Advance(1.5 + 0.144);
		TestEqual("still in the window", Run.Misses, 0);
		Run.Advance(1.5 + 0.146);
		TestTrue("miss clears the streak", Run.Misses == 1 && Run.Streak == 0);
		Tap(Run, 4, 1.7);
		TestTrue("stray press loses the full combo", Run.BadInputs == 1 && !Run.IsFullCombo());
	}
	auto Hold = [this](double ReleaseAt, bool bKept)
	{
		FQuintRun Run;
		Run.Begin({ { 1, 2, 0 } }, Expert, 5);
		Run.Press(0, 1);
		TestEqual("a hold pays at its end", Run.Score, 0);
		Run.Release(0, ReleaseAt);
		TestTrue(FString::Printf(TEXT("hold released at %.3f"), ReleaseAt), bKept ? Run.Score == 100 : Run.Score == 0 && Run.Misses == 1);
	};
	Hold(2.5, false);
	Hold(2.86, true);

	TestTrue("lanes sit side by side", Quint::PadOffset(0, 0) == -1 && Quint::PadOffset(0, 2) == 0 && Quint::PadOffset(2, 4) == 1.5 && Quint::PadOffset(3, 1) == -1 && !Quint::UsesPad(0, 1));
	TestTrue("hard and normal pads", Quint::LevelLanes[2] == 4 && Quint::PadForLane(2, 2) == 3 && Quint::PadForLane(1, 3) == 4);
	TestTrue("easy pads", Quint::PadForLane(0, 0) == 0 && Quint::PadForLane(0, 1) == 2 && Quint::PadForLane(0, 2) == 4);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintAbilitiesTest, "Quint.Abilities", Flags)
bool FQuintAbilitiesTest::RunTest(const FString&)
{
	constexpr int32 Expert = 3;
	auto Fresh = [](int32 Count = 60, double Gap = 0.4) { FQuintRun Run; Run.Begin(Line(Count, Gap), Expert, 60, true, 7); return Run; };
	auto PlayTo = [](FQuintRun& Run, double From, double To) { for (double Time = From; Time < To; Time += 0.01) { Run.AutoPlay(Time); Run.Advance(Time); } };
	{
		FQuintRun Run = Fresh();
		TestTrue("sections are marked", Run.Sections.Num() > 0 && Run.Sections[0].Left >= 4);
		const EQuintPower Paid = Run.Sections[0].Power;
		PlayTo(Run, 0, 9);
		TestTrue("a full section pays", Run.Stored.Num() == 1 && Run.Stored[0] == Paid);
		TestTrue("using it empties the slot", Run.UsePower(9) == Paid && !Run.Stored.Num());
		TestTrue("nothing left to use", Run.UsePower(9) == EQuintPower::Count);
	}
	{
		FQuintRun Run = Fresh();
		PlayTo(Run, 0, 4.2);
		Run.Advance(5.2);
		PlayTo(Run, 5.2, 9);
		TestTrue("a missed note loses the section", Run.Sections[0].bLost && !Run.Stored.Num());
	}
	{
		FQuintRun Run = Fresh();
		Run.Gain(EQuintPower::Shield, 0);
		Run.UsePower(0);
		TestTrue("shield blocks once", Run.Suffer(EQuintPower::Drain, 1, 0) == FQuintRun::EOutcome::Blocked && Run.Suffer(EQuintPower::Drain, 1, 0) == FQuintRun::EOutcome::Landed);
		Run.Gain(EQuintPower::Rush, 0);
		EQuintPower Taken = EQuintPower::Count;
		TestTrue("steal takes the ability", Run.Suffer(EQuintPower::PowerSteal, 1, 0, &Taken) == FQuintRun::EOutcome::Stolen && Taken == EQuintPower::Rush && !Run.Stored.Num());
		TestTrue("nothing left to steal", Run.Suffer(EQuintPower::PowerSteal, 1, 0) == FQuintRun::EOutcome::NothingToSteal);
	}
	{
		FQuintRun Run = Fresh();
		Run.Suffer(EQuintPower::LeftyFlip, 1, 2);
		TestTrue("notes about to land stay put", Run.Notes[4].Pad == 4); // at 2.6
		TestTrue("later notes are mirrored", Run.Notes[5].Pad == 4 && Run.Notes[6].Pad == 3); // from 3.0
		TestTrue("the mirror ends", Run.Notes[30].Pad == 0); // at 13.0
	}
	{
		FQuintRun Run = Fresh();
		PlayTo(Run, 0, 2);
		Run.Suffer(EQuintPower::DoubleNotes, 3, 2);
		const int32 Extra = Run.Notes.Num() - 60;
		TestTrue("notes are doubled", Extra >= 15);
		bool bSorted = true;
		for (int32 Index = 1; Index < Run.Notes.Num(); ++Index) bSorted &= Run.Notes[Index].Time >= Run.Notes[Index - 1].Time && !(Run.Notes[Index].Time == Run.Notes[Index - 1].Time && Run.Notes[Index].Pad == Run.Notes[Index - 1].Pad);
		TestTrue("in order, on their own pads", bSorted);
		PlayTo(Run, 2, 40);
		TestTrue("doubled notes can all be hit", !Run.Misses && !Run.BadInputs);
	}
	{
		FQuintRun Run = Fresh();
		Run.Suffer(EQuintPower::BrokenString, 2, 1.1); // pad 3, whose note is due at 1.8
		TestNotNull("the pad is broken", Run.BrokenString(2, 1.2));
		for (int32 Index = 0; Index < Quint::StringPresses; ++Index)
		{
			TestNotNull("until it has been hit enough", Run.BrokenString(2, 1.2 + Index * 0.02));
			Run.Press(2, 1.2 + Index * 0.02);
			Run.Release(2, 1.21 + Index * 0.02);
		}
		TestNull("then it works again", Run.BrokenString(2, 1.5));
		TestEqual("hammering is not a mistake", Run.BadInputs, 0);
	}
	{
		FQuintRun Run;
		Run.Begin(Line(3), Expert, 5);
		Run.Gain(EQuintPower::Boost, 0);
		Run.UsePower(0.5);
		Tap(Run, 0, 1);
		TestEqual("boost doubles points", Run.Score, 200);
	}
	{
		// A spectator repeats the log at its own frame rate and must get the same round.
		FRandomStream Random(11);
		for (int32 Round = 0; Round < 40; ++Round)
		{
			TArray<FQuintNote> Chart;
			for (double Time = 1; Time < 55; Time += Random.FRandRange(0.1f, 0.6f)) Chart.Add({ Time, Random.FRand() < 0.2f ? Random.FRandRange(0.3f, 1.5f) : 0, Random.RandHelper(5) });
			FQuintRun Player, Spectator;
			Player.Begin(Chart, Expert, 58, true, Round);
			Spectator.Begin(Chart, Expert, 58, true, Round);
			for (double Time = -1; Time < 59; Time += Random.FRandRange(0.004f, 0.03f))
			{
				if (Random.FRand() < 0.9f) Player.AutoPlay(Time);
				if (Random.FRand() < 0.01f) Player.Press(Random.RandHelper(5), Time);
				if (Random.FRand() < 0.01f) Player.Suffer(EQuintPower(Random.RandHelper(int32(EQuintPower::Shield))), Random.GetUnsignedInt(), Time);
				if (Random.FRand() < 0.01f) Player.UsePower(Time);
				Player.Advance(Time);
			}
			int32 At = 0;
			for (double Time = -1; Time < 59.2; Time += 0.13)
			{
				while (At < Player.Log.Num() && Player.Log[At].Time <= Time) Spectator.Apply(Player.Log[At++]);
				Spectator.Advance(Time);
			}
			Player.Advance(59.2);
			if (!TestTrue(FString::Printf(TEXT("replay %d: %d and %d points"), Round, Player.Score, Spectator.Score),
				Player.Score == Spectator.Score && Player.Hits == Spectator.Hits && Player.Misses == Spectator.Misses && Player.Notes.Num() == Spectator.Notes.Num())) break;
		}
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintProfileTest, "Quint.Profile", Flags)
bool FQuintProfileTest::RunTest(const FString&)
{
	auto Mark = [](int32 Code) { return FString::Chr(TCHAR(Code)); };
	{
		const FQuintName Both(Mark(0x1CBC) + Mark(0x272A) + TEXT("d3vn"));
		TestTrue("blank and star are applied and hidden", Both.Text == TEXT("d3vn") && Both.bMarker && Both.Color(FLinearColor::White) == FQuintName::Stars[0].Color);
		const FQuintName Two(TEXT("ab") + Mark(0x2605) + TEXT("c") + Mark(0x272A));
		TestTrue("the first star wins, wherever it is", Two.Text == TEXT("abc") && Two.Star == 1 && !Two.bMarker);
		TestTrue("a no-break space works too", FQuintName(TEXT("a") + Mark(0xA0)).bMarker);
		const FQuintName Plain(TEXT("Plain name"));
		TestTrue("other names are untouched", Plain.Text == TEXT("Plain name") && !Plain.bMarker && Plain.Color(FLinearColor::Red) == FLinearColor::Red);
		TestEqual("a name of only stars is still a name", FQuintName(Mark(0x272A)).Text, FString(TEXT("PLAYER")));
		for (const FQuintName::FStar& Star : FQuintName::Stars)
		{
			// Contrast against the lightest panel names are drawn on.
			const double Contrast = (Star.Color.GetLuminance() + 0.05) / (FLinearColor(0.03f, 0.10f, 0.17f).GetLuminance() + 0.05);
			TestTrue(FString::Printf(TEXT("star %x is readable (%.1f)"), int32(Star.Mark), Contrast), Contrast >= 2.4);
		}
	}
	{
		UQuintSave* Save = NewObject<UQuintSave>();
		Save->Keys = { EKeys::One, EKeys::Two, EKeys::Three, EKeys::Four, EKeys::Five };
		FQuintScore Old;
		Old.Score = 500;
		Save->Scores.Add(TEXT("x"), Old);
		Save->Repair();
		TestTrue("an older save keeps its keys and scores", Save->KeysOf(0).Main[4] == EKeys::Five && Save->Best(TEXT("x"))->Score == 500);
		Save->KeySet[2].Extra[1] = EKeys::Q;
		int32 Pad = 0, Which = 0;
		TestTrue("other difficulties follow Expert", Save->KeysOf(UQuintSave::KeySetOf(1)).Find(EKeys::Q, Pad, Which) && Pad == 1 && Which == 1);
		Save->KeysFollow[1] = 0;
		TestFalse("until they have their own", Save->KeysOf(UQuintSave::KeySetOf(2)).Find(EKeys::Q, Pad, Which));
		// What a restart gives back
		Save->Scheme = 2;
		Save->NoteSpeed = 1.75f;
		TArray<uint8> Bytes;
		UGameplayStatics::SaveGameToMemory(Save, Bytes);
		UQuintSave* Again = Cast<UQuintSave>(UGameplayStatics::LoadGameFromMemory(Bytes));
		if (TestNotNull("the save loads again", Again))
		{
			Again->Repair();
			TestTrue("scores survive a restart", Again->Best(TEXT("x")) && Again->Best(TEXT("x"))->Score == 500);
			TestTrue("keys survive a restart", Again->KeySet[2].Extra[1] == EKeys::Q && Again->KeySet[2].Main[4] == EKeys::Five && !Again->KeysFollow[1]);
			TestTrue("note settings survive a restart", Again->Scheme == 2 && Again->NoteSpeed == 1.75f);
		}
		TestFalse("an empty slot is not a key", Save->KeysOf(0).Find(FKey(), Pad, Which));
	}
	{
		UQuintLibrary* Library = NewObject<UQuintLibrary>(NewObject<UGameInstance>());
		Library->Data = NewObject<UQuintSave>();
		Library->Data->bVolatile = true;
		auto Play = [&](int32 Points) { FQuintScore Score; Score.Score = Points; return Library->RecordScore(TEXT("song"), Score); };
		TestTrue("scores are placed", Play(100) == 0 && Play(300) == 0 && Play(200) == 1 && Play(200) == 2);
		for (int32 Index = 0; Index < 8; ++Index) Play(1000 + Index);
		TestTrue("only the best are kept", Library->Data->Records[TEXT("song")].Top.Num() == FQuintRecord::Kept && Play(1) == INDEX_NONE && Library->Data->Records[TEXT("song")].Plays == 13);
	}
	return true;
}

/** Three players in one room, over the loopback connection. */
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintRoomsTest, "Quint.Rooms", Flags)
bool FQuintRoomsTest::RunTest(const FString&)
{
	TArray<TUniquePtr<FQuintParty>> P;
	for (int32 Index = 0; Index < 3; ++Index) P.Add(MakeUnique<FQuintParty>(IQuintLink::Make()));
	auto Wait = [&](TFunctionRef<bool()> Until, double Seconds = 3)
	{
		for (const double End = FPlatformTime::Seconds() + Seconds; FPlatformTime::Seconds() < End;)
		{
			for (auto& Party : P) if (Party) Party->Tick();
			if (Until()) return true;
			FPlatformProcess::Sleep(0.005f);
		}
		return false;
	};
	FQuintParty &Host = *P[0], &Guest = *P[1], &Late = *P[2];
	Host.Create(EQuintMode::Battle, EQuintOpen::Open);
	TestTrue("room listed", Wait([&] { Guest.Link->Search(); return Host.InRoom() && Guest.Link->Rooms.Num() == 1; }));
	TestTrue("cannot start without a song", !Host.StartProblem().IsEmpty());
	Host.Change([](FQuintRoom& R) { R.Song = R.Title = TEXT("Test"); R.Level = 3; });
	Host.SetStatus([](FQuintStatus& S) { S.bHasSong = true; });
	Guest.Link->Join(Host.Link->Room());
	TestTrue("room state arrives", Wait([&] { return Guest.Room.Song == TEXT("Test") && Host.Members.Num() == 2 && Host.Find(Guest.Me())->bKnown; }));
	TestTrue("a guest does not decide", !Guest.IsHost());
	Guest.Change([](FQuintRoom& R) { R.Song.Reset(); });
	TestTrue("a missing song stops the start", Host.StartProblem().Contains(TEXT("does not have")));
	Guest.SetStatus([](FQuintStatus& S) { S.bHasSong = S.bReady = true; });
	TestTrue("ready to start", Wait([&] { return Host.StartProblem().IsEmpty(); }));
	Host.StartRound();
	TestTrue("everyone loads", Wait([&] { return Guest.ShouldPlay() && Guest.Room.Phase == EQuintPhase::Loading; }));
	for (FQuintParty* Player : { &Host, &Guest }) Player->SetStatus([=](FQuintStatus& S) { S.Loaded = Player->Room.Round; });
	TestTrue("the round starts", Wait([&] { return Guest.Room.Phase == EQuintPhase::Playing; }));
	Wait([] { return false; }, 0.6);
	TestTrue("clocks agree", FMath::Abs(Host.RoundTime() - Guest.RoundTime()) < 0.02);

	// An attack reaches its target, and a steal comes back.
	int32 Landed = 0, Gained = 0;
	Guest.OnAttack = [&](EQuintPower, uint32, EQuintPower& Stolen) { ++Landed; Stolen = EQuintPower::Boost; return FQuintRun::EOutcome::Stolen; };
	Host.OnGain = [&](EQuintPower Power) { Gained += Power == EQuintPower::Boost; };
	TestTrue("the rival is the target", Host.Target() == Guest.Me());
	Host.Attack(EQuintPower::PowerSteal);
	TestTrue("attack and reward", Wait([&] { return Landed == 1 && Gained == 1; }));

	// Someone joins half way and watches.
	FQuintRun Run;
	Run.Begin(Line(30), 3, 30, true, 1);
	auto Play = [&](double From, double To) { for (double Time = From; Time < To; Time += 0.01) { Run.AutoPlay(Time); Run.Advance(Time); } Guest.Report(Run, To, false); };
	Play(0, 8);
	Late.Link->Join(Host.Link->Room());
	TestTrue("a late player sees the round", Wait([&] { return Late.Room.Phase == EQuintPhase::Playing && Late.Standings.Num() == 2; }));
	TestTrue("but is not in it", !Late.ShouldPlay());
	Late.Follow();
	TestTrue("the round so far arrives", Wait([&] { return Late.Feed(Guest.Me()).Until >= 8; }));
	Wait([] { return false; }, 0.15);
	Play(8, 20);
	TestTrue("then the rest", Wait([&] { return Late.Feed(Guest.Me()).Until >= 20 && Late.Feed(Guest.Me()).Log.Num() == Run.Log.Num(); }));

	TestTrue("players get each other's rounds without asking", Wait([&] { return Host.Feed(Guest.Me()).Until >= 20 && Host.Feed(Guest.Me()).Log.Num() == Run.Log.Num(); }));
	Late.Follow();
	Wait([] { return false; }, 0.2);
	TestEqual("asking twice repeats nothing", Late.Feed(Guest.Me()).Log.Num(), Run.Log.Num());

	Guest.Report(Run, 20, true);
	TestTrue("scores arrive", Wait([&] { return Host.TeamScore() == Run.Score && Late.TeamScore() == Run.Score; }));
	TestTrue("the leader is first", Host.Ranking()[0].Id == Guest.Me() && Host.Ranking()[1].Place == 2);
	TestTrue("still waiting for the host's score", Host.Room.Phase == EQuintPhase::Playing);

	// Someone who joins after a player has finished still gets that score.
	P.Add(MakeUnique<FQuintParty>(IQuintLink::Make()));
	Wait([&] { P[3]->Link->Search(); return P[3]->Link->Rooms.Num() == 1; });
	P[3]->Link->Join(Host.Link->Room());
	TestTrue("a finished score reaches a newcomer", Wait([&] { return P[3]->TeamScore() == Run.Score; }));
	P[3].Reset();
	Wait([&] { return Guest.Members.Num() == 3; });

	// The host disappears without finishing.
	P[0].Reset();
	TestTrue("another player takes over and ends the round", Wait([&] { return Guest.IsHost() && Guest.Room.Phase == EQuintPhase::Lobby && Late.Room.Phase == EQuintPhase::Lobby; }, 6));
	TestTrue("the one who left is marked", Guest.Standings.ContainsByPredicate([](const FQuintStanding& S) { return S.bLeft; }));

	// Junk must not get through. The engine logs each value it refuses.
	AddExpectedMessage(TEXT("Invalid boolean"), ELogVerbosity::Error, EAutomationExpectedMessageFlags::Contains, 0);
	const FQuintRoom Before = Guest.Room;
	FRandomStream Random(5);
	for (int32 Index = 0; Index < 3000; ++Index)
	{
		TArray<uint8> Junk;
		Junk.Add(uint8(Index % 12));
		for (int32 Count = Random.RandHelper(120); Count > 0; --Count) Junk.Add(uint8(Random.RandHelper(256)));
		Late.Link->Send(Guest.Me(), Junk, true);
		if (Index % 50 == 49) Wait([] { return false; }, 0.006);
	}
	TestEqual("junk does not start a round", Guest.Room.Round, Before.Round);
	TestEqual("junk does not change the song", Guest.Room.Title, Before.Title);
	TestEqual("junk does not drop or add anyone", Guest.Members.Num(), 2);
	return true;
}

/** Signs in to the running Steam client and opens a private room. Only with -QuintSteam, as friends see the game being played. */
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintSteamTest, "Quint.Steam", Flags)
bool FQuintSteamTest::RunTest(const FString&)
{
	if (!FParse::Param(FCommandLine::Get(), TEXT("QuintSteam")))
	{
		AddInfo("Skipped: no -QuintSteam.");
		return true;
	}
	FQuintParty Party(IQuintLink::Make());
	auto Wait = [&](TFunctionRef<bool()> Until)
	{
		for (const double End = FPlatformTime::Seconds() + 15; FPlatformTime::Seconds() < End; FPlatformProcess::Sleep(0.01f))
		{
			Party.Tick();
			if (Until()) return true;
		}
		return false;
	};
	if (!TestEqual("Steam connects", Party.Link->Problem(), FString())) return false;
	Party.Link->Search();
	TestTrue("the room list answers", Wait([&] { return !Party.Link->bSearching; }));
	Party.Create(EQuintMode::Battle, EQuintOpen::Invite);
	TestTrue("a room opens", Wait([&] { return Party.InRoom() && Party.IsHost(); }));
	TestTrue("with this player in it", Party.Members.Num() == 1 && Party.Members[0].Id == Party.Me() && !Party.Members[0].Name.IsEmpty() && Party.Room.Mode == EQuintMode::Battle);
	const uint64 Room = Party.Link->Room();
	Party.Leave();
	TestTrue("and closes", !Party.InRoom());
	Party.Link->Join(Room);
	TestTrue("a closed room is refused with a reason", Wait([&] { return !Party.Link->IsBusy(); }) && !Party.InRoom() && !Party.Link->Notice.IsEmpty());
	return true;
}

/** Compares parsed packages with the browser game's results. Needs -QuintParity=<file from Tools/parity.mjs>. */
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQuintChartsTest, "Quint.Charts", Flags)
bool FQuintChartsTest::RunTest(const FString&)
{
	FString File;
	TArray<FString> Lines;
	if (!FParse::Value(FCommandLine::Get(), TEXT("QuintParity="), File))
	{
		AddInfo("Skipped: no -QuintParity file given.");
		return true;
	}
	if (!TestTrue("parity file readable", FFileHelper::LoadFileToStringArray(Lines, *File))) return false;

	FQuintChart Chart;
	FString Label;
	int32 Songs = 0, Charts = 0;
	for (const FString& Row : Lines)
	{
		TArray<FString> Cells;
		Row.ParseIntoArray(Cells, TEXT("\t"), false);
		FQuintPackage Package;
		if (Cells[0] == TEXT("BAD"))
		{
			TestFalse(Cells[1] + TEXT(" is rejected"), Package.Open(Cells[1]).IsEmpty());
		}
		else if (Cells[0] == TEXT("SONG"))
		{
			Label = FPaths::GetCleanFilename(Cells[1]) + TEXT("/") + Cells[2];
			Chart = FQuintChart();
			const FString Problem = Package.Open(Cells[1]);
			TestEqual(Label + TEXT(" opens"), Problem, FString());
			const FQuintSong* Song = Package.GetSongs().FindByPredicate([&](const FQuintSong& S) { return S.Id == Cells[2]; });
			if (!TestNotNull(Label, Song)) continue;
			TestEqual(Label + TEXT(" title"), Song->Title, Cells[3]);
			TestEqual(Label + TEXT(" artist"), Song->Artist, Cells[4]);
			TestEqual(Label + TEXT(" year"), Song->Year, FCString::Atoi(*Cells[5]));
			FString Error;
			TestTrue(Label + TEXT(" chart loads"), Package.LoadChart(*Song, Chart, Error));
			TestNearlyEqual(Label + TEXT(" bpm"), Chart.Bpm, FCString::Atod(*Cells[6]), 0.01);
			++Songs;
		}
		else if (Cells[0] == TEXT("CHART"))
		{
			const int32 Part = FCString::Atoi(*Cells[1]), Level = FCString::Atoi(*Cells[2]);
			const TArray<FQuintNote>& Notes = Chart.Notes[Part][Level];
			double Time = 0, Duration = 0, Lane = 0;
			for (int32 Index = 0; Index < Notes.Num(); ++Index)
			{
				const int32 Weight = 1 + Index % 7;
				Time += Notes[Index].Time * Weight;
				Duration += Notes[Index].Duration * Weight;
				Lane += Notes[Index].Lane * Weight;
			}
			const FString Name = FString::Printf(TEXT("%s part %d level %d "), *Label, Part, Level);
			TestEqual(Name + TEXT("notes"), Notes.Num(), FCString::Atoi(*Cells[3]));
			TestNearlyEqual(Name + TEXT("times"), Time, FCString::Atod(*Cells[4]), 0.01);
			TestNearlyEqual(Name + TEXT("durations"), Duration, FCString::Atod(*Cells[5]), 0.01);
			TestNearlyEqual(Name + TEXT("lanes"), Lane, FCString::Atod(*Cells[6]), 0.01);
			++Charts;
		}
	}
	UE_LOG(LogTemp, Display, TEXT("QUINT compared %d songs and %d charts"), Songs, Charts);
	return Songs > 0;
}

#endif
