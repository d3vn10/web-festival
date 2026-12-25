#pragma once

#include "CoreMinimal.h"

class UTexture2D;

namespace Quint
{
	constexpr int32 NumParts = 4;
	constexpr int32 NumLevels = 4;
	constexpr int32 NumPads = 5;

	/** Judgment windows and pacing carried over from the browser game. */
	constexpr double HitWindow = 0.145;
	constexpr double GreatWindow = 0.100;
	constexpr double PerfectWindow = 0.055;
	constexpr double ScrollTime = 1.85;
	constexpr double LeadIn = 3.15;

	extern const TCHAR* const PartNames[NumParts];
	extern const TCHAR* const LevelNames[NumLevels];
	extern const int32 LevelLanes[NumLevels];

	/** Which of the five pads a chart lane uses: Easy plays 1-3-5, Normal and Hard 1-2-4-5, Expert all five. */
	int32 PadForLane(int32 Level, int32 Lane);
	/** The lane a pad has on that difficulty's highway, which is only as wide as the lanes it uses, or INDEX_NONE. */
	inline int32 LaneForPad(int32 Level, int32 Pad)
	{
		for (int32 Lane = 0; Lane < LevelLanes[Level]; ++Lane) if (PadForLane(Level, Lane) == Pad) return Lane;
		return INDEX_NONE;
	}
	inline bool UsesPad(int32 Level, int32 Pad) { return LaneForPad(Level, Pad) != INDEX_NONE; }
	/** How many lane widths a pad sits right of the highway's centre. */
	inline double PadOffset(int32 Level, int32 Pad) { return LaneForPad(Level, Pad) - (LevelLanes[Level] - 1) / 2.0; }
}

struct FQuintNote
{
	double Time = 0;
	double Duration = 0;
	int32 Lane = 0;
};

/** One song of a package, as listed in the library. */
struct FQuintSong
{
	FString Package;
	FString Id;
	FString Title;
	FString Artist;
	FString Album;
	FString Genre;
	FString Base;
	int32 Year = 0;
	double Length = 0;
	double Bpm = 120;
	int32 NoteCounts[Quint::NumParts][Quint::NumLevels] = {};
	TArray<double> Pans;
	TArray<double> Vols;
	TArray<double> Crowd;

	FString Key() const { return FPaths::GetCleanFilename(Package) + TEXT("/") + Id; }
	bool HasPart(int32 Part) const;
	/** 0..5 stars from how dense the chart is. */
	int32 Stars(int32 Part, int32 Level) const;
	friend FArchive& operator<<(FArchive& Ar, FQuintSong& Song);
};

/** Stereo audio, ready to play. */
struct FQuintPcm
{
	TArray<float> Samples; // interleaved
	int32 SampleRate = 44100;
	double StartTime = 0; // song time of the first frame, for previews
	int32 Frames() const { return Samples.Num() / 2; }
	double Duration() const { return double(Frames()) / SampleRate; }
};

struct FQuintChart
{
	TArray<FQuintNote> Notes[Quint::NumParts][Quint::NumLevels];
	double Length = 0;
	double Bpm = 120;
};

struct FQuintArtwork
{
	TArray<uint8> Bytes;
	bool bXbox = false;
};

/** Reads Rock Band style Xbox 360 packages: an STFS container with songs.dta, MIDI charts and multitrack audio. */
class FQuintPackage
{
public:
	/** Returns an empty string on success, otherwise a message for the player. */
	FString Open(const FString& Path);

	const TArray<FQuintSong>& GetSongs() const { return Songs; }
	bool LoadChart(const FQuintSong& Song, FQuintChart& Out, FString& Error);
	bool LoadArtwork(const FQuintSong& Song, FQuintArtwork& Out);
	/** Decodes Seconds of audio from Start (everything when Seconds is 0) and mixes the stems to stereo. */
	TSharedPtr<FQuintPcm> LoadAudio(const FQuintSong& Song, double Start, double Seconds, FString& Error);

private:
	struct FEntry
	{
		FString Name;
		bool bDirectory = false, bConsecutive = false;
		uint32 Blocks = 0, Start = 0, Size = 0;
		int32 Parent = 0xffff;
	};

	bool ReadAt(int64 Offset, int64 Count, uint8* Out);
	int64 BlockAddress(uint32 Block) const;
	uint32 NextBlock(uint32 Block);
	bool ReadBlocks(uint32 Start, uint32 Count, int64 Size, bool bConsecutive, TArray<uint8>& Out);
	bool ReadFile(const FString& Name, TArray<uint8>& Out);

	TUniquePtr<IFileHandle> Handle;
	int64 FileSize = 0;
	int64 FirstHash = 0;
	int32 Sex = 0;
	TMap<int64, TArray<uint8>> HashTables;
	TMap<FString, FEntry> Files;
	TArray<FQuintSong> Songs;
};

namespace Quint
{
	bool ParseMidi(const TArray<uint8>& Bytes, FQuintChart& Out, FString& Error);
	UTexture2D* CreateArtTexture(const FQuintArtwork& Art);
}
