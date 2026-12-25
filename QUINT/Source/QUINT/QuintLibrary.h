#pragma once

#include "GameFramework/SaveGame.h"
#include "QuintSong.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "QuintLibrary.generated.h"

USTRUCT()
struct FQuintScore
{
	GENERATED_BODY()
	UPROPERTY() int32 Score = 0;
	UPROPERTY() float Accuracy = 0;
	UPROPERTY() int32 BestStreak = 0;
	UPROPERTY() FString Rank;
	UPROPERTY() bool bFullCombo = false;
	UPROPERTY() bool bAllPerfect = false;
	UPROPERTY() FDateTime Date;
};

/** Everything played on one chart: a song, part and difficulty. */
USTRUCT()
struct FQuintRecord
{
	GENERATED_BODY()
	static constexpr int32 Kept = 8;
	UPROPERTY() TArray<FQuintScore> Top; // best first
	UPROPERTY() int32 Plays = 0;
};

/** The keys of one group of difficulties, by pad. */
USTRUCT()
struct FQuintKeySet
{
	GENERATED_BODY()
	UPROPERTY() TArray<FKey> Main = { EKeys::A, EKeys::S, EKeys::J, EKeys::K, EKeys::L };
	UPROPERTY() TArray<FKey> Extra = { FKey(), FKey(), FKey(), FKey(), FKey() }; // an optional second key
	FKey& Slot(int32 Pad, int32 Which) { return Which ? Extra[Pad] : Main[Pad]; }
	const FKey& Slot(int32 Pad, int32 Which) const { return Which ? Extra[Pad] : Main[Pad]; }
	/** Pad and which of its keys, or false. */
	bool Find(const FKey& Key, int32& Pad, int32& Which) const;
};

struct FQuintScheme
{
	const TCHAR* Name;
	FLinearColor Pads[Quint::NumPads];
};
namespace Quint
{
	constexpr int32 NumSchemes = 4;
	extern const FQuintScheme Schemes[NumSchemes];
}

/** Everything the player keeps between sessions. */
UCLASS()
class UQuintSave : public USaveGame
{
	GENERATED_BODY()

public:
	/** Easy, then Normal and Hard, then Expert. The first two can follow Expert instead. */
	static constexpr int32 KeySets = 3, ExpertKeys = 2;
	UPROPERTY() TArray<FQuintKeySet> KeySet;
	UPROPERTY() TArray<uint8> KeysFollow = { 1, 1 };
	static int32 KeySetOf(int32 Level) { return Level == 0 ? 0 : Level == 3 ? ExpertKeys : 1; }
	const FQuintKeySet& KeysOf(int32 Set) const { return KeySet[Set < ExpertKeys && KeysFollow[Set] ? ExpertKeys : Set]; }
	/** Kept in memory only: for the screenshot tour and tests. */
	bool bVolatile = false;
	/** Fills in whatever an older save did not have. */
	void Repair();
	UPROPERTY() FKey PowerKey = EKeys::SpaceBar;
	UPROPERTY() FKey TalkKey = EKeys::V;
	UPROPERTY() int32 VoiceMode = 1; // 0 off, 1 push to talk, 2 open microphone
	UPROPERTY() float VoiceVolume = 1;
	UPROPERTY() float Volume = 0.8f;
	UPROPERTY() bool bMuted = false;
	UPROPERTY() float AudioOffsetMs = 0;
	UPROPERTY() float NoteSpeed = 1; // 1..2.5 times the original scroll speed, which spreads the notes out
	UPROPERTY() int32 Scheme = 0; // colours of the pads
	UPROPERTY() int32 Stage = 0; // 0 studio, 1 rooftop
	UPROPERTY() bool bCurved = false;
	UPROPERTY() bool bReducedMotion = false;
	UPROPERTY() bool bFullscreen = false;
	UPROPERTY() int32 Quality = 2; // 0 low, 1 medium, 2 high
	UPROPERTY() int32 Part = 0;
	UPROPERTY() int32 Level = 1;
	UPROPERTY() int32 Sort = 0;
	UPROPERTY() TSet<FString> Favourites;
	UPROPERTY() TArray<FString> Folders;
	UPROPERTY() TMap<FString, FQuintRecord> Records;
	const FQuintScore* Best(const FString& Key) const { const FQuintRecord* Record = Records.Find(Key); return Record && Record->Top.Num() ? &Record->Top[0] : nullptr; }

	// Read from older saves by Repair, then empty.
	UPROPERTY() TArray<FKey> Keys;
	UPROPERTY() TMap<FString, FQuintScore> Scores;
};

struct FQuintLoadedSong
{
	TSharedPtr<FQuintSong> Song;
	FQuintChart Chart;
	TSharedPtr<FQuintPcm> Audio;
	FString Error;
};

/** Finds song packages, remembers what is in them, and loads them off the game thread. */
UCLASS()
class UQuintLibrary : public UGameInstanceSubsystem
{
	GENERATED_BODY()

public:
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	void Rescan();
	bool IsScanning() const { return bScanning; }
	int32 ScanDone() const { return Progress.IsValid() ? Progress->Done.load() : 0; }
	int32 ScanTotal() const { return Progress.IsValid() ? Progress->Total.load() : 0; }
	int32 Unreadable() const { return NumUnreadable; }
	/** Opens the system folder picker. */
	void AddFolder();
	void RemoveFolder(const FString& Folder);
	/** Folders called shared-music found beside the game, as the browser server uses. */
	const TArray<FString>& BuiltInFolders() const { return SharedFolders; }

	void Load(TSharedPtr<FQuintSong> Song, TFunction<void(TSharedPtr<FQuintLoadedSong>)> Done);
	void LoadPreview(TSharedPtr<FQuintSong> Song, TFunction<void(TSharedPtr<FQuintPcm>)> Done);
	void LoadArt(TSharedPtr<FQuintSong> Song, TFunction<void(UTexture2D*)> Done);

	static FString ScoreKey(const FQuintSong& Song, int32 Part, int32 Level);
	/** Adds a result to the chart's record. Returns its place from 0, or INDEX_NONE when it is not among the best. */
	int32 RecordScore(const FString& Key, const FQuintScore& Score);
	void Save() const;

	UPROPERTY() TObjectPtr<UQuintSave> Data;
	TArray<TSharedPtr<FQuintSong>> Songs;
	FSimpleMulticastDelegate OnChanged;

private:
	struct FProgress { std::atomic<int32> Done = 0, Total = 0; std::atomic<bool> bCancel = false; };
	TSharedPtr<FProgress> Progress;
	TArray<FString> SharedFolders;
	bool bScanning = false, bScanAgain = false;
	int32 NumUnreadable = 0;
	UPROPERTY() TMap<FString, TObjectPtr<UTexture2D>> Art;
};
