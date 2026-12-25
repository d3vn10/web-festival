#include "QuintSong.h"

#include "Async/ParallelFor.h"
#include "Engine/Texture2D.h"
#include "HAL/PlatformFileManager.h"
#include "ImageUtils.h"
#include "Misc/Paths.h"

THIRD_PARTY_INCLUDES_START
#include "vorbis/codec.h"
#include "vorbis/vorbisfile.h"
THIRD_PARTY_INCLUDES_END

namespace Quint
{
	const TCHAR* const PartNames[NumParts] = { TEXT("LEAD"), TEXT("BASS"), TEXT("DRUMS"), TEXT("KEYS") };
	const TCHAR* const LevelNames[NumLevels] = { TEXT("EASY"), TEXT("NORMAL"), TEXT("HARD"), TEXT("EXPERT") };
	const int32 LevelLanes[NumLevels] = { 3, 4, 4, 5 };

	int32 PadForLane(int32 Level, int32 Lane)
	{
		static const int32 Three[] = { 0, 2, 4 }, Four[] = { 0, 1, 3, 4 };
		return LevelLanes[Level] == 3 ? Three[Lane] : LevelLanes[Level] == 4 ? Four[Lane] : Lane;
	}
}

bool FQuintSong::HasPart(int32 Part) const
{
	for (int32 Count : NoteCounts[Part])
	{
		if (Count > 0) return true;
	}
	return false;
}

int32 FQuintSong::Stars(int32 Part, int32 Level) const
{
	const int32 Count = NoteCounts[Part][Level];
	if (!Count || Length <= 0) return 0;
	return FMath::Clamp(1 + FMath::FloorToInt32(Count / Length / 1.15), 1, 5);
}

FArchive& operator<<(FArchive& Ar, FQuintSong& Song)
{
	Ar << Song.Package << Song.Id << Song.Title << Song.Artist << Song.Album << Song.Genre << Song.Base << Song.Year
		<< Song.Length << Song.Bpm << Song.Pans << Song.Vols << Song.Crowd;
	for (auto& Part : Song.NoteCounts)
	{
		for (int32& Count : Part) Ar << Count;
	}
	return Ar;
}

// ---------------------------------------------------------------- STFS container

namespace
{
	constexpr int64 BlockSize = 0x1000;

	uint32 U24Le(const uint8* B) { return B[0] | B[1] << 8 | B[2] << 16; }
	uint32 U24Be(const uint8* B) { return B[0] << 16 | B[1] << 8 | B[2]; }
	uint32 U32Be(const uint8* B) { return uint32(B[0]) << 24 | B[1] << 16 | B[2] << 8 | B[3]; }
	uint32 U32Le(const uint8* B) { return uint32(B[3]) << 24 | B[2] << 16 | B[1] << 8 | B[0]; }
	bool Tag(const uint8* B, const char* Name) { return FMemory::Memcmp(B, Name, 4) == 0; }

	FString Latin1(const uint8* B, int32 Count)
	{
		FString Out;
		Out.Reserve(Count);
		for (int32 Index = 0; Index < Count; ++Index)
		{
			if (B[Index]) Out.AppendChar(TCHAR(B[Index]));
		}
		return Out;
	}
}

bool FQuintPackage::ReadAt(int64 Offset, int64 Count, uint8* Out)
{
	return Offset >= 0 && Count >= 0 && Offset + Count <= FileSize && Handle->Seek(Offset) && Handle->Read(Out, Count);
}

int64 FQuintPackage::BlockAddress(uint32 Block) const
{
	// Hash tables are interleaved with the data: one per 0xAA blocks, plus one per 0x70E4.
	int64 Backing = (int64((Block + 0xaa) / 0xaa) << Sex) + Block;
	if (Block >= 0xaa) Backing += int64((Block + 0x70e4) / 0x70e4) << Sex;
	if (Block >= 0x70e4) Backing += int64(1) << Sex;
	return Backing * BlockSize + FirstHash;
}

uint32 FQuintPackage::NextBlock(uint32 Block)
{
	int64 Table = 0;
	if (Block >= 0xaa)
	{
		Table = int64(Block / 0xaa) * (Sex ? 0xac : 0xab) + (int64(Block / 0x70e4 + 1) << Sex);
		if (Block >= 0x70e4) Table += int64(1) << Sex;
	}
	TArray<uint8>* Hashes = HashTables.Find(Table);
	if (!Hashes)
	{
		TArray<uint8> Data;
		Data.SetNumZeroed(BlockSize);
		if (!ReadAt(FirstHash + Table * BlockSize, BlockSize, Data.GetData())) return MAX_uint32;
		Hashes = &HashTables.Add(Table, MoveTemp(Data));
	}
	return U24Be(Hashes->GetData() + (Block % 0xaa) * 0x18 + 0x15);
}

bool FQuintPackage::ReadBlocks(uint32 Start, uint32 Count, int64 Size, bool bConsecutive, TArray<uint8>& Out)
{
	if (Size < 0 || Size > FileSize || int64(Count) * BlockSize < Size) return false;
	Out.SetNumUninitialized(Size);
	uint32 Block = Start;
	int64 Done = 0;
	while (Done < Size)
	{
		// Join neighbouring blocks into one read.
		const int64 Address = BlockAddress(Block);
		int64 Run = 0;
		do
		{
			Run += FMath::Min(BlockSize, Size - Done - Run);
			Block = bConsecutive ? Block + 1 : Done + Run < Size ? NextBlock(Block) : Block;
			if (Block == MAX_uint32) return false;
		}
		while (Done + Run < Size && BlockAddress(Block) == Address + Run);
		if (!ReadAt(Address, Run, Out.GetData() + Done)) return false;
		Done += Run;
	}
	return true;
}

bool FQuintPackage::ReadFile(const FString& Name, TArray<uint8>& Out)
{
	const FEntry* Entry = Files.Find(Name.ToLower());
	return Entry && ReadBlocks(Entry->Start, Entry->Blocks, Entry->Size, Entry->bConsecutive, Out);
}

// ---------------------------------------------------------------- songs.dta (a Lisp-like list file)

namespace
{
	struct FDta
	{
		FString Text;
		bool bList = false;
		TArray<FDta> Items;

		const FDta* Find(const TCHAR* Key) const
		{
			return Items.FindByPredicate([Key](const FDta& Item) { return Item.bList && Item.Items.Num() && Item.Items[0].Text == Key; });
		}
		FString Value(const TCHAR* Key) const
		{
			const FDta* Item = Find(Key);
			return Item && Item->Items.Num() > 1 ? Item->Items[1].Text : FString();
		}
		void Numbers(TArray<double>& Out) const
		{
			for (const FDta& Item : Items)
			{
				if (Item.bList) Item.Numbers(Out);
				else if (Item.Text.IsNumeric()) Out.Add(FCString::Atod(*Item.Text));
			}
		}
	};

	FDta ParseDta(const FString& S)
	{
		TArray<FDta> Stack;
		Stack.AddDefaulted_GetRef().bList = true;
		const int32 Num = S.Len();
		auto Special = [](TCHAR C) { return FCString::Strchr(TEXT("(){}[]\"';"), C) != nullptr; };
		for (int32 At = 0; At < Num;)
		{
			const TCHAR C = S[At];
			if (C == ';' || (C == '#' && (At == 0 || S[At - 1] == '\n')))
			{
				while (At < Num && S[At] != '\n') ++At;
			}
			else if (C == '(' || C == '{' || C == '[')
			{
				Stack.AddDefaulted_GetRef().bList = true;
				++At;
			}
			else if (C == ')' || C == '}' || C == ']')
			{
				if (Stack.Num() > 1)
				{
					FDta List = Stack.Pop();
					Stack.Last().Items.Add(MoveTemp(List));
				}
				++At;
			}
			else if (C == '"' || C == '\'')
			{
				FDta Item;
				for (++At; At < Num && S[At] != C; ++At)
				{
					if (C == '"' && S[At] == '\\' && At + 1 < Num) ++At;
					Item.Text.AppendChar(S[At]);
				}
				++At;
				Stack.Last().Items.Add(MoveTemp(Item));
			}
			else if (FChar::IsWhitespace(C) || !C)
			{
				++At;
			}
			else
			{
				FDta Item;
				while (At < Num && !FChar::IsWhitespace(S[At]) && !Special(S[At])) Item.Text.AppendChar(S[At++]);
				Stack.Last().Items.Add(MoveTemp(Item));
			}
		}
		return MoveTemp(Stack[0]);
	}
}

FString FQuintPackage::Open(const FString& Path)
{
	Handle.Reset(FPlatformFileManager::Get().GetPlatformFile().OpenRead(*Path));
	if (!Handle) return TEXT("This package could not be opened.");
	FileSize = Handle->Size();
	uint8 Head[0x400];
	if (!ReadAt(0, sizeof(Head), Head) || !(Tag(Head, "CON ") || Tag(Head, "LIVE") || Tag(Head, "PIRS")))
	{
		return TEXT("This file is not a song package.");
	}
	FirstHash = (int64(U32Be(Head + 0x340)) + 0xfff) & 0xfffff000;
	Sex = ~Head[0x37b] & 1;
	const uint32 TableBlocks = Head[0x37c] | Head[0x37d] << 8;

	TArray<uint8> Table;
	if (!ReadBlocks(U24Le(Head + 0x37e), TableBlocks, TableBlocks * BlockSize, TableBlocks == 1, Table))
	{
		return TEXT("This song package is truncated.");
	}
	TArray<FEntry> Entries;
	for (int32 At = 0; At + 0x40 <= Table.Num(); At += 0x40)
	{
		const uint8* Row = Table.GetData() + At;
		const uint8 Flags = Row[0x28];
		if (!(Flags & 0x3f)) break;
		FEntry& Entry = Entries.AddDefaulted_GetRef();
		Entry.Name = Latin1(Row, FMath::Min(Flags & 0x3f, 0x28));
		Entry.bDirectory = (Flags & 0x80) != 0;
		Entry.bConsecutive = (Flags & 0x40) != 0;
		Entry.Blocks = U24Le(Row + 0x29);
		Entry.Start = U24Le(Row + 0x2f);
		Entry.Parent = Row[0x32] << 8 | Row[0x33];
		Entry.Size = U32Be(Row + 0x34);
	}
	for (const FEntry& Entry : Entries)
	{
		if (Entry.bDirectory) continue;
		FString Full = Entry.Name;
		int32 Parent = Entry.Parent;
		for (int32 Guard = 0; Entries.IsValidIndex(Parent) && Guard < 64; ++Guard)
		{
			Full = Entries[Parent].Name / Full;
			Parent = Entries[Parent].Parent;
		}
		Files.Add(Full.ToLower(), Entry);
	}

	FString DtaName;
	for (const auto& File : Files)
	{
		if (File.Key.EndsWith(TEXT("songs/songs.dta"))) { DtaName = File.Key; break; }
	}
	TArray<uint8> Dta;
	if (DtaName.IsEmpty() || !ReadFile(DtaName, Dta)) return TEXT("This package has no song list.");
	FString Text = Latin1(Dta.GetData(), Dta.Num());
	{
		// Packages say which encoding they use; the default is Latin-1.
		FString Squeezed = Text.Replace(TEXT(" "), TEXT("")).Replace(TEXT("\t"), TEXT("")).Replace(TEXT("\r"), TEXT("")).Replace(TEXT("\n"), TEXT(""));
		if (Squeezed.Contains(TEXT("(encodingutf8")) || Squeezed.Contains(TEXT("(encoding'utf8")) || Squeezed.Contains(TEXT("('encoding'utf8")) || Squeezed.Contains(TEXT("('encoding''utf8")))
		{
			const FUTF8ToTCHAR Utf8(reinterpret_cast<const ANSICHAR*>(Dta.GetData()), Dta.Num());
			Text = FString::ConstructFromPtrSize(Utf8.Get(), Utf8.Length());
		}
	}
	for (const FDta& Entry : ParseDta(Text).Items)
	{
		if (!Entry.bList || !Entry.Items.Num()) continue;
		FQuintSong Song;
		Song.Package = Path;
		Song.Id = Entry.Items[0].Text;
		Song.Title = Entry.Value(TEXT("name"));
		if (Song.Title.IsEmpty()) Song.Title = Song.Id;
		Song.Artist = Entry.Value(TEXT("artist"));
		Song.Album = Entry.Value(TEXT("album_name"));
		Song.Genre = Entry.Value(TEXT("genre")).Replace(TEXT("_"), TEXT(" "));
		Song.Year = FCString::Atoi(*Entry.Value(TEXT("year_released")));
		const FDta* Audio = Entry.Find(TEXT("song"));
		if (Audio)
		{
			Song.Base = Audio->Value(TEXT("name")).ToLower();
			if (const FDta* Pans = Audio->Find(TEXT("pans"))) Pans->Numbers(Song.Pans);
			if (const FDta* Vols = Audio->Find(TEXT("vols"))) Vols->Numbers(Song.Vols);
		}
		const FDta* Crowd = Audio ? Audio->Find(TEXT("crowd_channels")) : nullptr;
		if (!Crowd) Crowd = Entry.Find(TEXT("crowd_channels"));
		if (Crowd) Crowd->Numbers(Song.Crowd);
		if (Song.Base.IsEmpty()) Song.Base = FString::Printf(TEXT("songs/%s/%s"), *Song.Id, *Song.Id).ToLower();
		if (Files.Contains(Song.Base + TEXT(".mid"))) Songs.Add(MoveTemp(Song));
	}
	return Songs.Num() ? FString() : FString(TEXT("This package has no playable chart."));
}

// ---------------------------------------------------------------- MIDI chart

bool Quint::ParseMidi(const TArray<uint8>& Bytes, FQuintChart& Out, FString& Error)
{
	struct FGem { uint32 Tick; int32 Key; int64 End; };
	struct FTempo { uint32 Tick; double PerBeat; double Seconds; };
	struct FTrack { FString Name; TArray<FGem> Notes; };

	const uint8* B = Bytes.GetData();
	const int64 Num = Bytes.Num();
	Error = TEXT("The chart in this package is damaged.");
	if (Num < 14 || !Tag(B, "MThd")) return false;
	const int32 TrackCount = B[10] << 8 | B[11];
	const int32 Division = B[12] << 8 | B[13];
	if (!Division || Division & 0x8000) return false;

	TArray<FTrack> Tracks;
	TArray<FTempo> Tempos;
	uint32 LastTick = 0;
	int64 At = 8 + int64(U32Be(B + 4));
	for (int32 Index = 0; Index < TrackCount && At + 8 <= Num; ++Index)
	{
		if (!Tag(B + At, "MTrk")) return false;
		const int64 End = FMath::Min(Num, At + 8 + int64(U32Be(B + At + 4)));
		At += 8;
		auto Byte = [&]() -> uint8 { return At < End ? B[At++] : 0; };
		auto VarLen = [&]() -> uint32
		{
			uint32 Value = 0;
			uint8 Next;
			do { Next = Byte(); Value = Value << 7 | (Next & 0x7f); } while (Next & 0x80 && At < End);
			return Value;
		};
		FTrack& Track = Tracks.AddDefaulted_GetRef();
		TMap<int32, int32> Active;
		uint32 Tick = 0;
		uint8 Status = 0;
		while (At < End)
		{
			Tick += VarLen();
			if (At >= End) break;
			uint8 Event = B[At];
			if (Event >= 0x80)
			{
				++At;
				if (Event < 0xf0) Status = Event;
			}
			else Event = Status;
			if (Event == 0xff)
			{
				const uint8 Type = Byte();
				const int64 Length = FMath::Min<int64>(VarLen(), End - At);
				if (Type == 0x03) Track.Name = Latin1(B + At, Length);
				if (Type == 0x51 && Length >= 3) Tempos.Add({ Tick, U24Be(B + At) / 1e6, 0 });
				At += Length;
			}
			else if (Event == 0xf0 || Event == 0xf7)
			{
				At += VarLen();
			}
			else
			{
				const uint8 Kind = Event & 0xf0;
				const uint8 Note = Byte();
				const uint8 Velocity = Kind == 0xc0 || Kind == 0xd0 ? 0 : Byte();
				if (Kind != 0x90 && Kind != 0x80) continue;
				const int32 Key = (Event & 0x0f) * 128 + Note;
				if (const int32* Held = Active.Find(Key)) Track.Notes[*Held].End = Tick;
				if (Kind == 0x90 && Velocity > 0) Active.Add(Key, Track.Notes.Add({ Tick, Note, -1 }));
				else Active.Remove(Key);
			}
		}
		LastTick = FMath::Max(LastTick, Tick);
		At = End;
	}

	Algo::StableSortBy(Tempos, &FTempo::Tick);
	if (!Tempos.Num() || Tempos[0].Tick > 0) Tempos.Insert({ 0, 0.5, 0 }, 0);
	for (int32 Index = 1; Index < Tempos.Num(); ++Index)
	{
		const FTempo& Last = Tempos[Index - 1];
		Tempos[Index].Seconds = Last.Seconds + double(Tempos[Index].Tick - Last.Tick) / Division * Last.PerBeat;
	}
	auto Time = [&](uint32 Tick)
	{
		const int32 Index = Algo::UpperBoundBy(Tempos, Tick, &FTempo::Tick) - 1;
		return Tempos[Index].Seconds + double(Tick - Tempos[Index].Tick) / Division * Tempos[Index].PerBeat;
	};
	Out.Length = Time(LastTick);
	Out.Bpm = FMath::RoundToDouble(6000 / Tempos[0].PerBeat) / 100;

	static const TCHAR* const TrackNames[NumParts] = { TEXT("PART GUITAR"), TEXT("PART BASS"), TEXT("PART DRUMS"), TEXT("PART KEYS") };
	static const int32 LowestKey[NumLevels] = { 60, 72, 84, 96 };
	for (int32 Part = 0; Part < NumParts; ++Part)
	{
		const FTrack* Track = Tracks.FindByPredicate([&](const FTrack& T) { return T.Name.Equals(TrackNames[Part], ESearchCase::CaseSensitive); });
		if (!Track) continue;
		for (int32 Level = 0; Level < NumLevels; ++Level)
		{
			const int32 Low = LowestKey[Level], Lanes = LevelLanes[Level];
			int32 Highest = -1;
			for (const FGem& Gem : Track->Notes)
			{
				if (Gem.Key >= Low && Gem.Key <= Low + 4) Highest = FMath::Max(Highest, Gem.Key - Low);
			}
			TArray<FQuintNote>& Notes = Out.Notes[Part][Level];
			Notes.Reset();
			TSet<uint64> Seen;
			for (const FGem& Gem : Track->Notes)
			{
				if (Gem.Key < Low || Gem.Key > Low + 4) continue;
				// Five frets fold onto the 3, 4 or 5 lanes this difficulty has.
				const int32 Fret = Gem.Key - Low;
				const int32 Lane = Highest < Lanes ? Fret : FMath::FloorToInt32(Fret * (Lanes - 1) / 4.0 + 0.5);
				bool bDuplicate = false;
				Seen.Add(uint64(Gem.Tick) << 3 | Lane, &bDuplicate);
				if (bDuplicate) continue;
				FQuintNote& Note = Notes.AddDefaulted_GetRef();
				Note.Time = Time(Gem.Tick);
				Note.Lane = Lane;
				if (Part != 2 && Gem.End >= 0 && double(Gem.End - Gem.Tick) >= Division / 4.0) Note.Duration = Time(uint32(Gem.End)) - Note.Time;
			}
			Notes.StableSort([](const FQuintNote& L, const FQuintNote& R) { return L.Time != R.Time ? L.Time < R.Time : L.Lane < R.Lane; });
		}
	}
	Error.Reset();
	return true;
}

bool FQuintPackage::LoadChart(const FQuintSong& Song, FQuintChart& Out, FString& Error)
{
	TArray<uint8> Midi;
	if (!ReadFile(Song.Base + TEXT(".mid"), Midi))
	{
		Error = TEXT("The chart is missing from this package.");
		return false;
	}
	return Quint::ParseMidi(Midi, Out, Error);
}

// ---------------------------------------------------------------- audio

namespace
{
	struct FOggSource
	{
		const uint8* Data;
		int64 Size;
		int64 At = 0;

		static size_t Read(void* Out, size_t Size, size_t Count, void* User)
		{
			FOggSource& S = *static_cast<FOggSource*>(User);
			const int64 Bytes = FMath::Min<int64>(Size * Count, S.Size - S.At);
			FMemory::Memcpy(Out, S.Data + S.At, Bytes);
			S.At += Bytes;
			return Size ? Bytes / Size : 0;
		}
		static int Seek(void* User, ogg_int64_t Offset, int Whence)
		{
			FOggSource& S = *static_cast<FOggSource*>(User);
			const int64 Target = Whence == SEEK_SET ? Offset : Whence == SEEK_CUR ? S.At + Offset : S.Size + Offset;
			if (Target < 0 || Target > S.Size) return -1;
			S.At = Target;
			return 0;
		}
		static long Tell(void* User) { return long(static_cast<FOggSource*>(User)->At); }

		bool Open(OggVorbis_File& File)
		{
			const ov_callbacks Callbacks = { &Read, &Seek, nullptr, &Tell };
			return ov_open_callbacks(this, &File, nullptr, 0, Callbacks) == 0;
		}
	};
}

TSharedPtr<FQuintPcm> FQuintPackage::LoadAudio(const FQuintSong& Song, double Start, double Seconds, FString& Error)
{
	TArray<uint8> Mogg;
	if (!ReadFile(Song.Base + TEXT(".mogg"), Mogg) || Mogg.Num() < 16)
	{
		Error = TEXT("This package has no audio.");
		return nullptr;
	}
	const uint32 OggAt = U32Le(Mogg.GetData() + 4);
	if (U32Le(Mogg.GetData()) != 0x0a || int64(OggAt) + 4 > Mogg.Num() || !Tag(Mogg.GetData() + OggAt, "OggS"))
	{
		Error = TEXT("The audio in this package is encrypted, so it can't be played.");
		return nullptr;
	}
	const uint8* Ogg = Mogg.GetData() + OggAt;
	const int64 OggSize = Mogg.Num() - OggAt;

	Error = TEXT("The audio in this package is damaged.");
	int32 Channels = 0, SampleRate = 0;
	int64 Total = 0;
	{
		FOggSource Source{ Ogg, OggSize };
		OggVorbis_File File;
		if (!Source.Open(File)) return nullptr;
		if (const vorbis_info* Info = ov_info(&File, -1))
		{
			Channels = Info->channels;
			SampleRate = Info->rate;
		}
		Total = ov_pcm_total(&File, -1);
		ov_clear(&File);
	}
	if (Channels <= 0 || SampleRate <= 0 || Total <= 0) return nullptr;

	const int64 First = Seconds > 0 ? FMath::Clamp<int64>(int64(Start * SampleRate), 0, FMath::Max<int64>(0, Total - SampleRate)) : 0;
	const int64 Frames = Seconds > 0 ? FMath::Min<int64>(Total - First, int64(Seconds * SampleRate)) : Total;
	if (Frames * 2 > MAX_int32) return nullptr;

	// Mix the stems with the package's pans and volumes. Crowd stems stay silent.
	TArray<FVector2f> Gains;
	for (int32 Channel = 0; Channel < Channels; ++Channel)
	{
		const double Gain = Song.Crowd.Contains(double(Channel)) ? 0 : FMath::Pow(10.0, (Song.Vols.IsValidIndex(Channel) ? Song.Vols[Channel] : 0) / 20);
		const double Angle = ((Song.Pans.IsValidIndex(Channel) ? Song.Pans[Channel] : 0) + 1) * UE_DOUBLE_PI / 4;
		Gains.Add(FVector2f(Gain * FMath::Cos(Angle), Gain * FMath::Sin(Angle)));
	}
	if (Channels <= 2 && !Song.Crowd.Num() && !Song.Vols.Num() && !Song.Pans.Num())
	{
		Gains[0] = Channels == 1 ? FVector2f(1, 1) : FVector2f(1, 0);
		if (Channels == 2) Gains[1] = FVector2f(0, 1);
	}

	TSharedPtr<FQuintPcm> Pcm = MakeShared<FQuintPcm>();
	Pcm->SampleRate = SampleRate;
	Pcm->StartTime = double(First) / SampleRate;
	Pcm->Samples.SetNumZeroed(Frames * 2);

	// Vorbis seeks to exact samples, so slices of the song decode in parallel.
	const int32 Slices = FMath::Clamp(int32(Frames / (SampleRate * 10)), 1, FMath::Clamp(FPlatformMisc::NumberOfCores(), 1, 8));
	TArray<float> Peaks;
	Peaks.SetNumZeroed(Slices);
	std::atomic<bool> bFailed = false;
	ParallelFor(Slices, [&](int32 Slice)
	{
		const int64 From = Frames * Slice / Slices, To = Frames * (Slice + 1) / Slices;
		FOggSource Source{ Ogg, OggSize };
		OggVorbis_File File;
		if (!Source.Open(File)) { bFailed = true; return; }
		if (First + From > 0 && ov_pcm_seek(&File, First + From) != 0) bFailed = true;
		float* Out = Pcm->Samples.GetData() + From * 2;
		int64 Left = To - From;
		int32 Stream = 0;
		while (Left > 0 && !bFailed)
		{
			float** Data = nullptr;
			const long Got = ov_read_float(&File, &Data, int(FMath::Min<int64>(Left, 4096)), &Stream);
			if (Got == OV_HOLE) continue;
			if (Got <= 0) break;
			for (int32 Channel = 0; Channel < Channels; ++Channel)
			{
				const FVector2f Gain = Gains[Channel];
				const float* In = Data[Channel];
				if (Gain.IsZero()) continue;
				for (long Index = 0; Index < Got; ++Index)
				{
					Out[Index * 2] += In[Index] * Gain.X;
					Out[Index * 2 + 1] += In[Index] * Gain.Y;
				}
			}
			for (long Index = 0; Index < Got * 2; ++Index) Peaks[Slice] = FMath::Max(Peaks[Slice], FMath::Abs(Out[Index]));
			Out += Got * 2;
			Left -= Got;
		}
		ov_clear(&File);
	});
	if (bFailed) return nullptr;
	const float Peak = FMath::Max(Peaks);
	if (Peak > 0.98f)
	{
		const float Scale = 0.98f / Peak;
		for (float& Sample : Pcm->Samples) Sample *= Scale;
	}
	Error.Reset();
	return Pcm;
}

// ---------------------------------------------------------------- cover art

bool FQuintPackage::LoadArtwork(const FQuintSong& Song, FQuintArtwork& Out)
{
	TArray<FString> Parts;
	Song.Base.ParseIntoArray(Parts, TEXT("/"));
	if (!Parts.Num()) return false;
	const FString Stem = Parts.Last(), Folder = Parts.Num() > 1 ? Parts[Parts.Num() - 2] : Stem;
	FString Name;
	for (const FString& Candidate : { Stem, Folder })
	{
		const FString Path = FString::Printf(TEXT("songs/%s/gen/%s_keep.png_xbox"), *Folder, *Candidate);
		if (Files.Contains(Path)) { Name = Path; break; }
	}
	if (Name.IsEmpty())
	{
		for (const auto& File : Files)
		{
			if (File.Key.EndsWith(TEXT(".png_xbox")) && (Name.IsEmpty() || File.Key.EndsWith(TEXT("_keep.png_xbox")))) Name = File.Key;
		}
	}
	Out.bXbox = !Name.IsEmpty();
	if (Name.IsEmpty())
	{
		for (const auto& File : Files)
		{
			const FString Leaf = FPaths::GetCleanFilename(File.Key), Ext = FPaths::GetExtension(Leaf);
			const bool bImage = Ext == TEXT("png") || Ext == TEXT("jpg") || Ext == TEXT("jpeg");
			if (bImage && (Leaf.Contains(TEXT("album")) || Leaf.Contains(TEXT("cover")) || Leaf.Contains(TEXT("art")))) Name = File.Key;
		}
	}
	return !Name.IsEmpty() && ReadFile(Name, Out.Bytes) && Out.Bytes.Num() <= 16 * 1024 * 1024;
}

UTexture2D* Quint::CreateArtTexture(const FQuintArtwork& Art)
{
	if (!Art.bXbox) return FImageUtils::ImportBufferAsTexture2D(Art.Bytes);
	// Xbox textures are ordinary DXT blocks with every 16-bit word byte-swapped.
	const uint8* B = Art.Bytes.GetData();
	if (Art.Bytes.Num() < 32) return nullptr;
	const uint8 Bpp = B[1];
	const uint32 Encoding = U32Le(B + 2);
	const int32 Width = B[7] | B[8] << 8, Height = B[9] | B[10] << 8;
	const bool bDxt1 = Encoding == 0x08 || (Encoding == 0 && Bpp == 4), bDxt5 = Encoding == 0x18 || (Encoding == 0 && Bpp == 8);
	if (!(bDxt1 || bDxt5) || Width < 4 || Height < 4 || Width > 4096 || Height > 4096 || Width % 4 || Height % 4) return nullptr;
	const int64 Size = int64(Width / 4) * (Height / 4) * (bDxt5 ? 16 : 8);
	if (Art.Bytes.Num() < 32 + Size) return nullptr;
	UTexture2D* Texture = UTexture2D::CreateTransient(Width, Height, bDxt5 ? PF_DXT5 : PF_DXT1);
	if (!Texture) return nullptr;
	FTexture2DMipMap& Mip = Texture->GetPlatformData()->Mips[0];
	uint8* Out = static_cast<uint8*>(Mip.BulkData.Lock(LOCK_READ_WRITE));
	for (int64 Index = 0; Index + 1 < Size; Index += 2)
	{
		Out[Index] = B[32 + Index + 1];
		Out[Index + 1] = B[32 + Index];
	}
	Mip.BulkData.Unlock();
	Texture->SRGB = true;
	Texture->UpdateResource();
	return Texture;
}
