#include "QuintRun.h"

using namespace Quint;

static constexpr double MinBreak = 6.0;

const FQuintPowerInfo Quint::Powers[int32(EQuintPower::Count)] = {
	{ TEXT("FLIP NOTES"), TEXT("Lanes trade places"), 8, false },
	{ TEXT("LEFTY FLIP"), TEXT("The highway is mirrored"), 8, false },
	{ TEXT("BROKEN STRING"), TEXT("A pad locks until it is hammered loose"), 8, false },
	{ TEXT("AMP OVERLOAD"), TEXT("The highway shakes"), 8, false },
	{ TEXT("DOUBLE NOTES"), TEXT("Extra notes that pay nothing"), 8, false },
	{ TEXT("POWER STEAL"), TEXT("Takes a stored ability"), 0, false },
	{ TEXT("BLACKOUT"), TEXT("Notes stay dark until they are close"), 8, false },
	{ TEXT("RUSH"), TEXT("Notes come in much faster"), 8, false },
	{ TEXT("STREAK DRAIN"), TEXT("The multiplier drops to 1x"), 0, false },
	{ TEXT("SHIELD"), TEXT("Blocks the next attack"), 0, true },
	{ TEXT("BOOST"), TEXT("Double points"), 10, true },
};

void FQuintRun::Begin(const TArray<FQuintNote>& Chart, int32 InLevel, double InLength, bool bBattle, uint32 Seed)
{
	*this = FQuintRun();
	Level = InLevel;
	Length = InLength;
	for (int32 Lane = 0; Lane < LevelLanes[Level]; ++Lane) PadMask |= 1 << PadForLane(Level, Lane);
	for (const FQuintNote& Source : Chart)
	{
		FNote& Note = Notes.AddDefaulted_GetRef();
		static_cast<FQuintNote&>(Note) = Source;
		Note.Pad = PadForLane(Level, Source.Lane);
	}
	if (bBattle) MarkSections(Seed);
	if (Length <= MinBreak || !Notes.Num()) return;
	double Cursor = 0;
	for (const FNote& Note : Notes)
	{
		if (Note.Time - Cursor >= MinBreak)
		{
			Breaks.Add({ Cursor, Note.Time, FMath::Max(Cursor, Note.Time - ScrollTime), Cursor == 0, false });
		}
		Cursor = FMath::Max(Cursor, Note.Time + Note.Duration);
	}
	if (Length - Cursor >= MinBreak + 1.5) Breaks.Add({ Cursor, Length, Length, false, true });
}

const FQuintBreak* FQuintRun::ActiveBreak(double Time) const
{
	return Breaks.FindByPredicate([Time](const FQuintBreak& B) { return Time >= B.Start && Time < B.End; });
}

bool FQuintRun::IsHolding(int32 Pad) const
{
	for (const auto& Hold : Holds)
	{
		if (Notes[Hold.Key].Pad == Pad) return true;
	}
	return false;
}

const FQuintEffect* FQuintRun::ActiveEffect(EQuintPower Kind, double Time) const
{
	return Effects.FindByPredicate([=](const FQuintEffect& E) { return E.Kind == Kind && Time >= E.Start && Time < E.End; });
}

const FQuintEffect* FQuintRun::BrokenString(int32 Pad, double Time) const
{
	return Effects.FindByPredicate([=](const FQuintEffect& E) { return E.Kind == EQuintPower::BrokenString && E.Pad == Pad && Time >= E.Start && Time < E.End; });
}

// ---------------------------------------------------------------- judging

void FQuintRun::ScoreHit(FNote& Note, FHold How, double Time)
{
	Note.State = ENote::Hit;
	Note.bPerfect = How.Kind == EQuintJudgment::Perfect;
	++Hits;
	++(How.Kind == EQuintJudgment::Perfect ? Perfects : How.Kind == EQuintJudgment::Great ? Greats : Goods);
	BestStreak = FMath::Max(BestStreak, ++Streak);
	if (!Note.bExtra) Score += (Note.bPerfect ? 100 : 70) * Multiplier() * (ActiveEffect(EQuintPower::Boost, Time) ? 2 : 1);
	Events.Add({ Note.Pad, How.Kind, Time, How.Offset });
	if (Note.Section != INDEX_NONE && !--Sections[Note.Section].Left && !Sections[Note.Section].bLost) Store(Sections[Note.Section].Power);
}

void FQuintRun::Miss(FNote& Note, EQuintJudgment Kind, double Time)
{
	Note.State = ENote::Missed;
	++Misses;
	Streak = 0;
	Events.Add({ Note.Pad, Kind, Time });
	if (IsPowered(Note))
	{
		Sections[Note.Section].bLost = true;
		PowerEvents.Add({ FQuintPowerEvent::EKind::SectionLost, Sections[Note.Section].Power });
	}
}

bool FQuintRun::Advance(double Time)
{
	Time = Latest = FMath::Max(Time, Latest);
	// Oldest first, so the result never depends on how often this is called.
	for (;;)
	{
		int32 Ended = INDEX_NONE;
		double Due = Time;
		for (const auto& Hold : Holds)
		{
			const double End = Notes[Hold.Key].Time + Notes[Hold.Key].Duration;
			if (End < Due || (End == Due && (Ended == INDEX_NONE || Hold.Key < Ended))) { Ended = Hold.Key; Due = End; }
		}
		while (FirstPending < Notes.Num() && Notes[FirstPending].State != ENote::Pending) ++FirstPending;
		const bool bMissed = FirstPending < Notes.Num() && Time - Notes[FirstPending].Time > HitWindow;
		if (bMissed && (Ended == INDEX_NONE || Notes[FirstPending].Time + HitWindow < Due)) Miss(Notes[FirstPending], EQuintJudgment::Miss, Time);
		else if (Ended != INDEX_NONE) ScoreHit(Notes[Ended], Holds.FindAndRemoveChecked(Ended), Notes[Ended].Time + Notes[Ended].Duration);
		else break;
	}
	return Time >= Length + HitWindow;
}

void FQuintRun::Press(int32 Pad, double Time)
{
	if (Pressed[Pad]) return;
	Time = Reach(Time);
	Log.Add({ Time, FQuintInput::EKind::Down, uint8(Pad) });
	Pressed[Pad] = true;
	if (!UsesPad(Pad)) return;
	if (FQuintEffect* Broken = const_cast<FQuintEffect*>(BrokenString(Pad, Time)))
	{
		if (++Broken->Presses < StringPresses) return;
		Broken->End = Time;
		PowerEvents.Add({ FQuintPowerEvent::EKind::Repaired, EQuintPower::BrokenString });
		return;
	}
	int32 Match = INDEX_NONE;
	double Closest = HitWindow;
	for (int32 Index = FirstPending; Index < Notes.Num() && Notes[Index].Time <= Time + HitWindow; ++Index)
	{
		const FNote& Note = Notes[Index];
		const double Distance = FMath::Abs(Note.Time - Time);
		if (Note.State == ENote::Pending && Note.Pad == Pad && Distance <= Closest)
		{
			Match = Index;
			Closest = Distance;
		}
	}
	if (Match == INDEX_NONE)
	{
		if (Time < 0) return;
		Streak = 0;
		++BadInputs;
		Events.Add({ Pad, EQuintJudgment::BadInput, Time });
		return;
	}
	FNote& Note = Notes[Match];
	// GREAT and GOOD are both the browser game's 70-point hit; the split only changes what is shown.
	const FHold How{ Closest <= PerfectWindow ? EQuintJudgment::Perfect : Closest <= GreatWindow ? EQuintJudgment::Great : EQuintJudgment::Good, Time - Note.Time };
	if (Note.Duration > 0 && Time < Note.Time + Note.Duration)
	{
		Note.State = ENote::Holding;
		Holds.Add(Match, How);
		Events.Add({ Pad, How.Kind, Time, How.Offset });
	}
	else ScoreHit(Note, How, Time);
}

void FQuintRun::Release(int32 Pad, double Time)
{
	if (!Pressed[Pad]) return;
	Time = Reach(Time);
	Log.Add({ Time, FQuintInput::EKind::Up, uint8(Pad) });
	Pressed[Pad] = false;
	for (auto It = Holds.CreateIterator(); It; ++It)
	{
		FNote& Note = Notes[It.Key()];
		if (Note.Pad != Pad) continue;
		if (Time >= Note.Time + Note.Duration - HitWindow) ScoreHit(Note, It.Value(), Time);
		else Miss(Note, EQuintJudgment::HoldLost, Time);
		It.RemoveCurrent();
	}
}

// ---------------------------------------------------------------- abilities

void FQuintRun::MarkSections(uint32 Seed)
{
	constexpr int32 Most = 8, Least = 4;
	constexpr double Span = 5, Gap = 13;
	FRandomStream Random(static_cast<int32>(Seed));
	double From = Notes.Num() ? Notes[0].Time + 3 : 0;
	for (int32 Index = 0; Index < Notes.Num(); ++Index)
	{
		if (Notes[Index].Time < From) continue;
		int32 End = Index;
		while (End < Notes.Num() && End - Index < Most && Notes[End].Time - Notes[Index].Time <= Span) ++End;
		// Never cut a chord in half.
		while (End < Notes.Num() && End > Index && Notes[End].Time - Notes[End - 1].Time < 0.01) ++End;
		if (End - Index < Least) continue;
		FSection& Section = Sections.AddDefaulted_GetRef();
		Section.Left = End - Index;
		Section.Power = EQuintPower(Random.RandHelper(int32(EQuintPower::Count)));
		for (int32 Note = Index; Note < End; ++Note) Notes[Note].Section = Sections.Num() - 1;
		From = Notes[End - 1].Time + Gap;
		Index = End - 1;
	}
}

void FQuintRun::Store(EQuintPower Power)
{
	// A full rack drops its oldest ability, so a new one is never wasted.
	if (Stored.Num() == PowerSlots) Stored.RemoveAt(0);
	Stored.Add(Power);
	PowerEvents.Add({ FQuintPowerEvent::EKind::Gained, Power });
}

EQuintPower FQuintRun::UsePower(double Time)
{
	Time = Reach(Time);
	if (!Stored.Num()) return EQuintPower::Count;
	const EQuintPower Power = Stored[0];
	Stored.RemoveAt(0);
	Log.Add({ Time, FQuintInput::EKind::Use, uint8(Power) });
	if (Power == EQuintPower::Shield) bShield = true;
	if (Power == EQuintPower::Boost) Effects.Add({ Power, Time, Time + Powers[int32(Power)].Seconds });
	return Power;
}

void FQuintRun::Gain(EQuintPower Power, double Time)
{
	Time = Reach(Time);
	Log.Add({ Time, FQuintInput::EKind::Gain, uint8(Power) });
	Store(Power);
}

FQuintRun::EOutcome FQuintRun::Suffer(EQuintPower Power, uint32 Seed, double Time, EQuintPower* Stolen)
{
	Time = Reach(Time);
	Log.Add({ Time, FQuintInput::EKind::Suffer, uint8(Power), Seed });
	if (bShield)
	{
		bShield = false;
		PowerEvents.Add({ FQuintPowerEvent::EKind::Blocked, Power });
		return EOutcome::Blocked;
	}
	PowerEvents.Add({ FQuintPowerEvent::EKind::Suffered, Power });
	const int32 Lanes = LevelLanes[Level];
	const double Start = Time + PowerDelay, End = Start + Powers[int32(Power)].Seconds;
	switch (Power)
	{
	case EQuintPower::PowerSteal:
	{
		if (!Stored.Num()) return EOutcome::NothingToSteal;
		if (Stolen) *Stolen = Stored[0];
		Stored.RemoveAt(0);
		return EOutcome::Stolen;
	}
	case EQuintPower::Drain: Streak = 0; break;
	case EQuintPower::FlipNotes:
	{
		const int32 Turn = 1 + int32(Seed % uint32(Lanes - 1));
		MoveLanes(Start, End, [=](int32 Lane) { return (Lane + Turn) % Lanes; });
		Effects.Add({ Power, Time, End });
		break;
	}
	case EQuintPower::LeftyFlip:
		MoveLanes(Start, End, [=](int32 Lane) { return Lanes - 1 - Lane; });
		Effects.Add({ Power, Time, End });
		break;
	case EQuintPower::DoubleNotes:
		DoubleNotes(Start, End, Seed);
		Effects.Add({ Power, Time, End });
		break;
	case EQuintPower::BrokenString:
	{
		// A pad that is being held, or is already broken, is left alone.
		for (int32 Try = 0; Try < Lanes; ++Try)
		{
			const int32 Pad = PadForLane(Level, int32((Seed + uint32(Try)) % uint32(Lanes)));
			if (IsHolding(Pad) || BrokenString(Pad, Time)) continue;
			Effects.Add({ Power, Time, Time + Powers[int32(Power)].Seconds, Pad });
			break;
		}
		break;
	}
	default: Effects.Add({ Power, Time, Time + Powers[int32(Power)].Seconds }); break;
	}
	return EOutcome::Landed;
}

void FQuintRun::MoveLanes(double From, double To, TFunctionRef<int32(int32)> Lane)
{
	for (int32 Index = FirstPending; Index < Notes.Num() && Notes[Index].Time < To; ++Index)
	{
		FNote& Note = Notes[Index];
		if (Note.Time < From || Note.State != ENote::Pending) continue;
		Note.Lane = Lane(Note.Lane);
		Note.Pad = PadForLane(Level, Note.Lane);
	}
	TrimHolds();
}

void FQuintRun::DoubleNotes(double From, double To, uint32 Seed)
{
	// New notes only ever land after the ones in play, so indices already in use stay valid.
	const int32 Lanes = LevelLanes[Level];
	double Last = -1;
	for (int32 Index = FirstPending; Index < Notes.Num() && Notes[Index].Time < To; ++Index)
	{
		const FNote Source = Notes[Index];
		if (Source.Time < From || Source.State != ENote::Pending || Source.Time - Last < 0.2) continue;
		Last = Source.Time;
		for (int32 Try = 0; Try < Lanes - 1; ++Try)
		{
			const int32 Lane = (Source.Lane + 1 + int32((Seed + uint32(Index + Try)) % uint32(Lanes - 1))) % Lanes;
			const bool bBusy = Notes.ContainsByPredicate([&](const FNote& Other)
			{
				return Other.Lane == Lane && Other.Time < Source.Time + 0.2 && Other.Time + Other.Duration > Source.Time - 0.2;
			});
			if (bBusy) continue;
			FNote Extra;
			Extra.Time = Source.Time;
			Extra.Lane = Lane;
			Extra.Pad = PadForLane(Level, Lane);
			Extra.bExtra = true;
			Notes.Insert(Extra, Index + 1);
			++Index;
			break;
		}
	}
}

/** Moved notes can land inside a hold on the same pad; end the hold just before them. */
void FQuintRun::TrimHolds()
{
	int32 Last[NumPads];
	for (int32& Index : Last) Index = INDEX_NONE;
	for (int32 Index = 0; Index < Notes.Num(); ++Index)
	{
		const FNote& Note = Notes[Index];
		if (Note.State != ENote::Pending && Note.State != ENote::Holding) continue;
		if (Last[Note.Pad] != INDEX_NONE)
		{
			FNote& Before = Notes[Last[Note.Pad]];
			const double Room = Note.Time - 0.18 - Before.Time;
			if (Before.Duration > Room) Before.Duration = Room < 0.2 ? 0 : Room;
		}
		Last[Note.Pad] = Index;
	}
}

void FQuintRun::Apply(const FQuintInput& Input)
{
	switch (Input.Kind)
	{
	case FQuintInput::EKind::Down: Press(Input.Arg, Input.Time); break;
	case FQuintInput::EKind::Up: Release(Input.Arg, Input.Time); break;
	case FQuintInput::EKind::Use: UsePower(Input.Time); break;
	case FQuintInput::EKind::Suffer: Suffer(EQuintPower(Input.Arg), Input.Seed, Input.Time); break;
	case FQuintInput::EKind::Gain: Gain(EQuintPower(Input.Arg), Input.Time); break;
	default: break;
	}
}

void FQuintRun::AutoPlay(double Time)
{
	for (int32 Pad = 0; Pad < NumPads; ++Pad)
	{
		if (!IsHolding(Pad)) Release(Pad, Time);
		if (BrokenString(Pad, Time)) Press(Pad, Time);
	}
	for (int32 Index = FirstPending; Index < Notes.Num() && Notes[Index].Time <= Time; ++Index)
	{
		if (Notes[Index].State != ENote::Pending) continue;
		const int32 Pad = Notes[Index].Pad;
		if (BrokenString(Pad, Time)) continue;
		Release(Pad, Time);
		Press(Pad, Time);
	}
}

const TCHAR* FQuintRun::Rank() const
{
	// S, A, B and C keep the browser game's cut-offs. S+ and F extend the ends of the scale.
	const double Accuracy = FinalAccuracy();
	return Accuracy >= 0.98 ? TEXT("S+") : Accuracy >= 0.9 ? TEXT("S") : Accuracy >= 0.75 ? TEXT("A")
		: Accuracy >= 0.5 ? TEXT("B") : Accuracy >= 0.25 ? TEXT("C") : TEXT("F");
}
