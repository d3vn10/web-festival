#pragma once

#include "QuintSong.h"

enum class EQuintJudgment : uint8 { Perfect, Great, Good, Miss, HoldLost, BadInput };

struct FQuintEvent
{
	int32 Pad = 0;
	EQuintJudgment Kind = EQuintJudgment::Miss;
	double Time = 0;
	double Offset = 0; // how late the press was; negative when early
	bool IsHit() const { return Kind <= EQuintJudgment::Good; }
};

struct FQuintBreak
{
	double Start = 0, End = 0, AppearAt = 0;
	bool bIntro = false, bOutro = false;
};

/** Battle abilities, earned by hitting every note of a highlighted section. */
enum class EQuintPower : uint8
{
	FlipNotes, LeftyFlip, BrokenString, AmpOverload, DoubleNotes, PowerSteal, Blackout, Rush, Drain, Shield, Boost,
	Count
};

struct FQuintPowerInfo
{
	const TCHAR* Name;
	const TCHAR* Effect;
	double Seconds;
	bool bSelf; // helps its owner instead of hurting an opponent
};

namespace Quint
{
	extern const FQuintPowerInfo Powers[int32(EQuintPower::Count)];
	constexpr int32 PowerSlots = 3;
	constexpr int32 StringPresses = 10; // presses that repair a broken string
	constexpr double PowerDelay = 1.0; // how far ahead of the pads an attack starts to change notes
}

struct FQuintEffect
{
	EQuintPower Kind = EQuintPower::Count;
	double Start = 0, End = 0;
	int32 Pad = INDEX_NONE;
	int32 Presses = 0;
};

/** What the player should be told about abilities. */
struct FQuintPowerEvent
{
	enum class EKind : uint8 { Gained, Suffered, Blocked, Repaired, SectionLost };
	EKind Kind;
	EQuintPower Power;
};

/** Everything that can change a round. Replaying these over the same chart and seed gives the same round. */
struct FQuintInput
{
	enum class EKind : uint8 { Down, Up, Use, Suffer, Gain, Count };
	double Time = 0;
	EKind Kind = EKind::Down;
	uint8 Arg = 0; // pad or ability
	uint32 Seed = 0;
	bool IsValid() const { return FMath::IsFinite(Time) && Kind < EKind::Count && Arg < (Kind <= EKind::Up ? Quint::NumPads : int32(EQuintPower::Count)); }
	friend FArchive& operator<<(FArchive& Ar, FQuintInput& Input) { return Ar << Input.Time << Input.Kind << Input.Arg << Input.Seed; }
};

/** The rules of a round: matching, holds, streaks, scoring and abilities. Knows nothing about rendering, audio or the network. */
class FQuintRun
{
public:
	enum class ENote : uint8 { Pending, Holding, Hit, Missed };
	struct FNote : FQuintNote
	{
		ENote State = ENote::Pending;
		int32 Pad = 0;
		int32 Section = INDEX_NONE;
		bool bPerfect = false;
		bool bExtra = false; // added by Double Notes: must be hit but pays nothing
	};
	struct FSection
	{
		int32 Left = 0;
		bool bLost = false;
		EQuintPower Power = EQuintPower::Shield;
	};

	/** Battle rounds highlight note sections; Seed decides what each one pays. */
	void Begin(const TArray<FQuintNote>& Chart, int32 InLevel, double InLength, bool bBattle = false, uint32 Seed = 0);
	/** Settles everything that expired by Time, in the order it was due. Returns true once the round is over. */
	bool Advance(double Time);
	void Press(int32 Pad, double Time);
	void Release(int32 Pad, double Time);
	/** Spends the oldest stored ability. Returns Count when there is none. */
	EQuintPower UsePower(double Time);
	enum class EOutcome : uint8 { Landed, Blocked, Stolen, NothingToSteal };
	/** An opponent's ability lands. Stolen receives what a Power-Up Steal took. */
	EOutcome Suffer(EQuintPower Power, uint32 Seed, double Time, EQuintPower* Stolen = nullptr);
	void Gain(EQuintPower Power, double Time);
	/** Repeats one step of another player's log. */
	void Apply(const FQuintInput& Input);
	/** Plays the chart perfectly; used to demo and test the game. */
	void AutoPlay(double Time);

	int32 Multiplier() const { return FMath::Min(4, 1 + Streak / 10); }
	/** Accuracy over the notes judged so far. */
	double LiveAccuracy() const { return Hits + Misses ? double(Hits) / (Hits + Misses) : 1; }
	double FinalAccuracy() const { return Notes.Num() ? double(Hits) / Notes.Num() : 0; }
	bool IsFullCombo() const { return Notes.Num() && Hits == Notes.Num() && !BadInputs; }
	bool IsAllPerfect() const { return IsFullCombo() && Perfects == Notes.Num(); }
	const TCHAR* Rank() const;
	const FQuintBreak* ActiveBreak(double Time) const;
	bool UsesPad(int32 Pad) const { return PadMask & 1 << Pad; }
	bool IsHolding(int32 Pad) const;
	const FQuintEffect* ActiveEffect(EQuintPower Kind, double Time) const;
	const FQuintEffect* BrokenString(int32 Pad, double Time) const;
	/** Part of a highlighted section that can still be completed. */
	bool IsPowered(const FNote& Note) const { return Note.Section != INDEX_NONE && !Sections[Note.Section].bLost; }

	TArray<FNote> Notes;
	TArray<FQuintBreak> Breaks;
	TArray<FSection> Sections;
	/** Judgments and ability news since the presentation last drained them. */
	TArray<FQuintEvent> Events;
	TArray<FQuintPowerEvent> PowerEvents;
	TArray<FQuintInput> Log;
	TArray<FQuintEffect> Effects;
	TArray<EQuintPower> Stored;
	bool bShield = false;
	bool Pressed[Quint::NumPads] = {};
	int32 FirstPending = 0;
	int32 Score = 0, Streak = 0, BestStreak = 0, Hits = 0, Misses = 0, BadInputs = 0;
	int32 Perfects = 0, Greats = 0, Goods = 0;
	int32 Level = 0;
	double Length = 0;

private:
	struct FHold { EQuintJudgment Kind; double Offset; };
	/** Catches up to Time and returns it, never earlier than what is already settled. */
	double Reach(double Time) { Advance(Time); return Latest; }
	void ScoreHit(FNote& Note, FHold How, double Time);
	void Miss(FNote& Note, EQuintJudgment Kind, double Time);
	void Store(EQuintPower Power);
	void MarkSections(uint32 Seed);
	void MoveLanes(double From, double To, TFunctionRef<int32(int32)> Lane);
	void DoubleNotes(double From, double To, uint32 Seed);
	void TrimHolds();

	TMap<int32, FHold> Holds; // note index -> how it was struck
	int32 PadMask = 0;
	double Latest = -1000;
};
