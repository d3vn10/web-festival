#pragma once

#include "GameFramework/GameModeBase.h"
#include "QuintLibrary.h"
#include "QuintParty.h"
#include "Styling/SlateBrush.h"
#include "QuintGame.generated.h"

class AQuintStage;
class UQuintMusic;
class UQuintVoice;

enum class EQuintScreen : uint8 { Title, Songs, Loading, Playing, Paused, Results, Online, Room };

/** Runs the game from title to results: owns the round, the stage, the music and the interface. */
UCLASS()
class AQuintGame : public AGameModeBase
{
	GENERATED_BODY()

public:
	AQuintGame();
	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type Reason) override;
	virtual void Tick(float DeltaSeconds) override;

	// Flow
	void Go(EQuintScreen Next);
	void PlaySelected();
	void Restart();
	void Pause();
	void Resume();
	void QuitRound();
	void OpenSettings(bool bOpen);
	void ExitGame();
	/** Back from the song list, to the room when choosing for one. */
	void LeaveSongs();

	// Playing together
	bool CanWatch() const;
	void WatchRound(uint64 Id = 0);
	void WatchNext(int32 Step);
	void UsePower();
	void AnswerInvitation(bool bJoin);
	TArray<FQuintFriend> Friends;
	/** The room's song in this player's library, or null. */
	TSharedPtr<FQuintSong> RoomSong() const { return SharedSong; }

	// Song selection
	void Select(TSharedPtr<FQuintSong> Song);
	void SetPart(int32 Part);
	void SetLevel(int32 Level);
	void TogglePreview();
	bool IsPreviewing() const { return bPreviewing; }

	// Settings
	UQuintSave& Save() const { return *Library->Data; }
	void ApplySettings(bool bVideo);
	/** Slot is a KeySlot, PowerSlot or TalkSlot. */
	static constexpr int32 PowerSlot = UQuintSave::KeySets * Quint::NumPads * 2, TalkSlot = PowerSlot + 1;
	static int32 KeySlot(int32 Set, int32 Pad, int32 Which) { return (Set * 2 + Which) * Quint::NumPads + Pad; }
	void ListenForKey(int32 Slot) { ListeningPad = Slot; Message.Reset(); }
	/** The keys of the round being played. */
	const FQuintKeySet& Keys() const { return Save().KeysOf(UQuintSave::KeySetOf(RunLevel)); }

	// Input; both return true when the key was used
	bool KeyDown(const FKey& Key, bool bRepeat);
	bool KeyUp(const FKey& Key);
	/** Finger tells the two keys of a pad and the mouse apart. */
	void PadDown(int32 Pad, int32 Finger = 2);
	void PadUp(int32 Pad, int32 Finger = 2);

	/** Art from the supplied sheets, by sprite name. */
	const FSlateBrush* Art(FName Name);

	EQuintScreen Screen = EQuintScreen::Title;
	bool bSettings = false;
	int32 ListeningPad = INDEX_NONE;
	int32 PauseChoice = 0;

	FQuintRun Run;
	TSharedPtr<FQuintLoadedSong> Loaded;
	TSharedPtr<FQuintSong> Selected;
	int32 RunPart = 0, RunLevel = 0;
	/** The current or last round belongs to the room. */
	bool bOnlineRound = false;
	/** Following another player's round instead of playing. */
	bool bWatching = false;
	TUniquePtr<FQuintParty> Party;
	uint64 WatchedId = 0;

	/** The other players' rounds, replayed here from what they send. */
	struct FPadFeedback
	{
		FQuintEvent Event;
		double At = -10;
	};
	struct FRival
	{
		uint64 Id = 0;
		FQuintRun Run;
		int32 Replayed = 0;
		double Time = 0;
		FPadFeedback Pads[Quint::NumPads];
		EQuintJudgment Judged = EQuintJudgment::Miss;
		double JudgedAt = -10, WrongAt = -10;
	};
	TArray<FRival> Rivals;

	/** How this round compares with the best on this chart. */
	bool bNewBest = false;
	bool bRecorded = false; // this kind of round counts
	int32 OldBest = 0, Place = INDEX_NONE;
	FString BestLine() const;

	/** The celebration between the last note and the results. */
	struct FFinale
	{
		double At = -100;
		int32 Level = 0, Score = 0;
		bool bFull = false, bPerfect = false;
		FString Rank = TEXT("A"), Song;
		/** 0 with misses, then 1 to 4 for a full combo from Easy to Expert, and one more when every note was perfect. */
		int32 Grade() const { return bFull ? 1 + Level + bPerfect : 0; }
		double Seconds() const { static const double Lengths[] = { 3.2, 4.2, 4.8, 6.0, 8.0, 10.0 }; return Lengths[Grade()]; }
	};
	FFinale Finale;
	bool InFinale() const { return Screen == EQuintScreen::Results && Clock - Finale.At < Finale.Seconds(); }
	void SkipFinale();
	bool bAutoPlay = false;
	FString Message;

	/** What the on-screen feedback shows. */
	FPadFeedback PadFeedback[Quint::NumPads];
	int32 ShownMultiplier = 1;
	double MultiplierAt = -10;
	double ShownScore = 0, ScoreAt = -10; // the number on the tablet runs after the real one
	int32 ShownStreak = 0, LostStreak = 0;
	double StreakAt = -10, StreakLostAt = -10, MilestoneAt = -10, BestAt = -10;
	/** 1 at first, 2 at a streak of 200, and only a little more after that. */
	static double StreakSize(int32 Streak) { return 1 + FMath::Min(Streak, 200) / 200.0 + FMath::Clamp((Streak - 200) / 800.0, 0.0, 1.0) * 0.2; }
	struct FNews
	{
		struct FPart { FString Text; bool bName = false; };
		TArray<FPart> Parts;
		FLinearColor Color;
		double At = 0;
	};
	TArray<FNews> Feed;
	void Tell(TArray<FNews::FPart> Parts, FLinearColor Color);
	void Tell(const FString& Text, FLinearColor Color) { Tell(TArray<FNews::FPart>{ { Text } }, Color); }
	double ShownAt = 0; // when the current screen came into view, for entrances
	mutable FVector2D Lean = FVector2D::ZeroVector; // background parallax
	/** Loudness of the music at a place in the spectrum, 0..1. Menus without music get a gentle made-up one. */
	float Loudness(double Band) const;
	const FLinearColor* PadColors() const { return Quint::Schemes[Save().Scheme].Pads; }
	double Clock = 0; // seconds since start, for interface animation

	/** Song time after the player's audio offset. */
	double SongTime() const;
	double Beat() const; // 0..1 through the current beat

	UPROPERTY() TObjectPtr<UQuintLibrary> Library;
	UPROPERTY() TObjectPtr<UQuintMusic> Music;
	UPROPERTY() TObjectPtr<UQuintVoice> Voice;
	UPROPERTY() TObjectPtr<AQuintStage> Stage;

private:
	void BeginRun();
	void Prepare(FQuintRun& Target, uint64 Player, int32 Part, int32 Level) const;
	void TickRivals(double Time);
	void TickNumbers(float DeltaSeconds);
	void Celebrate(int32 Level, bool bFull, bool bPerfect, int32 Score, const FString& Rank);
	UTexture2D* MakeSoftDot();
	void Finish();
	void LoadRound(TFunction<void()> Ready);
	void BeginWatch(uint64 Id);
	void TickOnline();
	void FindSharedSong();
	void RefreshLists();
	/** The round is moving, even if a menu covers it. */
	bool IsLive() const { return Screen == EQuintScreen::Playing || (Screen == EQuintScreen::Paused && bOnlineRound); }
	void LetGo();
	void StartPreview();
	void StopPreview();

	UPROPERTY() TArray<TObjectPtr<UTexture2D>> ArtTextures;
	TMap<FName, TUniquePtr<FSlateBrush>> Brushes;
	TSharedPtr<class SQuintRoot> Root;
	TSharedPtr<class IInputProcessor> Input;
	FDelegateHandle FocusHandle;
	uint8 Held[Quint::NumPads] = {}; // fingers on each pad
	bool bPreviewing = false;
	bool bTalkKey = false, bWasInRoom = false;
	TSharedPtr<FQuintSong> SharedSong;
	FString SharedKey;
	uint32 LoadedRound = 0, StartedRound = 0;
	int32 Replayed = 0, ShownVersion = -1;
	uint64 ShownInvitation = 0;
	double ListsAt = 0, SearchAt = 0;
	FString SeenRooms;
	double PreviewAt = 0, PreviewEnds = 0;
	int32 LoadSerial = 0;

	// Unattended capture, for checking the look of every screen: -QuintShots
	void RunCapture(float DeltaSeconds);
	int32 CaptureStep = -1;
	double CaptureAt = 0, CaptureTime = 0;
	// The same for a room of several copies: -QuintLocal -QuintRoom=host|join|watch
	void RunRoomCapture();
	void CaptureShot(const FString& Name) const;
	void CaptureCheck(const FString& What, bool bPassed) const;
	void CaptureClick(double X, double Y);
	uint64 CaptureWatched = 0;
	FString RoomRole;
};
