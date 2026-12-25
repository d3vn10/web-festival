#include "QuintLibrary.h"

#include "Async/Async.h"
#include "Async/ParallelFor.h"
#include "Engine/Texture2D.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/FileManager.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/MemoryReader.h"
#include "Serialization/MemoryWriter.h"

#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <shobjidl.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

static const TCHAR* const SaveSlot = TEXT("Quint");
static constexpr int32 CacheVersion = 2; // 2: Hard has four lanes

namespace
{
	/** What a scan learned about one package file. Unchanged files are not opened again. */
	struct FScanned
	{
		int64 Size = 0;
		FDateTime Modified;
		TArray<FQuintSong> Songs;
		friend FArchive& operator<<(FArchive& Ar, FScanned& S) { return Ar << S.Size << S.Modified << S.Songs; }
	};

	FString CachePath() { return FPaths::ProjectSavedDir() / TEXT("Library.bin"); }

	void LoadCache(TMap<FString, FScanned>& Cache)
	{
		TArray<uint8> Bytes;
		if (!FFileHelper::LoadFileToArray(Bytes, *CachePath(), FILEREAD_Silent)) return;
		FMemoryReader Reader(Bytes);
		int32 Version = 0;
		Reader << Version;
		if (Version == CacheVersion) Reader << Cache;
		if (Reader.IsError()) Cache.Reset();
	}

	void ScanPackage(const FString& Path, FScanned& Out)
	{
		FQuintPackage Package;
		if (!Package.Open(Path).IsEmpty()) return;
		for (FQuintSong Song : Package.GetSongs())
		{
			FQuintChart Chart;
			FString Error;
			if (!Package.LoadChart(Song, Chart, Error)) continue;
			Song.Length = Chart.Length;
			Song.Bpm = Chart.Bpm;
			int32 Total = 0;
			for (int32 Part = 0; Part < Quint::NumParts; ++Part)
			{
				for (int32 Level = 0; Level < Quint::NumLevels; ++Level)
				{
					Song.NoteCounts[Part][Level] = Chart.Notes[Part][Level].Num();
					Total += Song.NoteCounts[Part][Level];
				}
			}
			if (Total) Out.Songs.Add(MoveTemp(Song));
		}
	}
}

const FQuintScheme Quint::Schemes[Quint::NumSchemes] = {
	{ TEXT("NEON"), { FLinearColor(0.03f, 0.62f, 1.f), FLinearColor(1.f, 0.05f, 0.30f), FLinearColor(0.06f, 1.f, 0.05f), FLinearColor(1.f, 0.30f, 0.015f), FLinearColor(0.34f, 0.06f, 1.f) } },
	{ TEXT("CLASSIC"), { FLinearColor(0.02f, 0.85f, 0.06f), FLinearColor(1.f, 0.02f, 0.03f), FLinearColor(1.f, 0.72f, 0.02f), FLinearColor(0.02f, 0.22f, 1.f), FLinearColor(1.f, 0.20f, 0.01f) } },
	{ TEXT("CANDY"), { FLinearColor(1.f, 0.22f, 0.62f), FLinearColor(0.22f, 0.85f, 1.f), FLinearColor(1.f, 0.70f, 0.22f), FLinearColor(0.24f, 1.f, 0.52f), FLinearColor(0.56f, 0.34f, 1.f) } },
	// Told apart by lightness as well as hue, so it works with the common kinds of colour blindness.
	{ TEXT("CLEAR"), { FLinearColor(0.01f, 0.18f, 0.72f), FLinearColor(1.f, 0.36f, 0.01f), FLinearColor(0.88f, 0.92f, 1.f), FLinearColor(0.12f, 0.62f, 1.f), FLinearColor(1.f, 0.86f, 0.06f) } },
};

bool FQuintKeySet::Find(const FKey& Key, int32& Pad, int32& Which) const
{
	for (Pad = 0; Pad < Quint::NumPads; ++Pad) for (Which = 0; Which < 2; ++Which) if (Slot(Pad, Which) == Key && Key.IsValid()) return true;
	return false;
}

void UQuintSave::Repair()
{
	if (KeySet.Num() != KeySets) KeySet.SetNum(KeySets);
	if (KeysFollow.Num() != ExpertKeys) KeysFollow = { 1, 1 };
	for (FQuintKeySet& Set : KeySet)
	{
		if (Keys.Num() == Quint::NumPads) Set.Main = Keys;
		if (Set.Main.Num() != Quint::NumPads) Set.Main = FQuintKeySet().Main;
		Set.Extra.SetNum(Quint::NumPads);
	}
	Keys.Reset();
	for (const auto& Old : Scores)
	{
		FQuintRecord& Record = Records.FindOrAdd(Old.Key);
		if (!Record.Top.Num()) { Record.Top.Add(Old.Value); Record.Plays = FMath::Max(1, Record.Plays); }
	}
	Scores.Reset();
	NoteSpeed = FMath::Clamp(NoteSpeed, 1.f, 2.5f);
	Scheme = FMath::Clamp(Scheme, 0, Quint::NumSchemes - 1);
}

void UQuintLibrary::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);
	Data = Cast<UQuintSave>(UGameplayStatics::LoadGameFromSlot(SaveSlot, 0));
	if (!Data) Data = NewObject<UQuintSave>(this);
	Data->Repair();

	// The repository keeps songs in shared-music/, and packaged builds may sit anywhere below it.
	for (FString Folder = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir()); ; )
	{
		const FString Candidate = Folder / TEXT("shared-music");
		if (IFileManager::Get().DirectoryExists(*Candidate)) SharedFolders.AddUnique(Candidate);
		const FString Parent = FPaths::GetPath(Folder);
		if (Parent.IsEmpty() || Parent == Folder) break;
		Folder = Parent;
	}
	Rescan();
}

void UQuintLibrary::Deinitialize()
{
	if (Progress) Progress->bCancel = true;
	Super::Deinitialize();
}

void UQuintLibrary::Rescan()
{
	if (bScanning)
	{
		bScanAgain = true;
		return;
	}
	bScanning = true;
	Progress = MakeShared<FProgress>();
	TArray<FString> Folders = SharedFolders;
	for (const FString& Folder : Data->Folders) Folders.AddUnique(Folder);

	Async(EAsyncExecution::Thread, [Folders, State = Progress, Weak = TWeakObjectPtr<UQuintLibrary>(this)]
	{
		TMap<FString, FScanned> Cache, Found;
		LoadCache(Cache);
		TArray<FString> Paths;
		for (const FString& Folder : Folders)
		{
			TArray<FString> Files;
			IFileManager::Get().FindFilesRecursive(Files, *Folder, TEXT("*"), true, false);
			for (const FString& File : Files)
			{
				if (File.EndsWith(TEXT(".con")) || File.EndsWith(TEXT("rb3con"))) Paths.AddUnique(File);
			}
		}
		State->Total = Paths.Num();
		TArray<FScanned> Results;
		Results.SetNum(Paths.Num());
		ParallelFor(Paths.Num(), [&](int32 Index)
		{
			if (State->bCancel) return;
			FScanned& Result = Results[Index];
			const FFileStatData Stat = IFileManager::Get().GetStatData(*Paths[Index]);
			const FScanned* Old = Cache.Find(Paths[Index]);
			if (Old && Old->Size == Stat.FileSize && Old->Modified == Stat.ModificationTime) Result = *Old;
			else
			{
				Result.Size = Stat.FileSize;
				Result.Modified = Stat.ModificationTime;
				ScanPackage(Paths[Index], Result);
			}
			++State->Done;
		}, EParallelForFlags::Unbalanced | EParallelForFlags::BackgroundPriority);
		if (State->bCancel) return;

		TArray<TSharedPtr<FQuintSong>> Songs;
		int32 Bad = 0;
		for (int32 Index = 0; Index < Paths.Num(); ++Index)
		{
			Bad += Results[Index].Songs.Num() == 0;
			for (const FQuintSong& Song : Results[Index].Songs) Songs.Add(MakeShared<FQuintSong>(Song));
			Found.Add(Paths[Index], MoveTemp(Results[Index]));
		}
		TArray<uint8> Bytes;
		FMemoryWriter Writer(Bytes);
		int32 Version = CacheVersion;
		Writer << Version << Found;
		FFileHelper::SaveArrayToFile(Bytes, *CachePath());

		AsyncTask(ENamedThreads::GameThread, [Weak, Bad, Songs = MoveTemp(Songs)]() mutable
		{
			UQuintLibrary* Self = Weak.Get();
			if (!Self) return;
			Self->Songs = MoveTemp(Songs);
			Self->NumUnreadable = Bad;
			Self->bScanning = false;
			UE_LOG(LogTemp, Display, TEXT("QUINT library: %d songs, %d packages without a playable chart"), Self->Songs.Num(), Bad);
			Self->OnChanged.Broadcast();
			if (Self->bScanAgain)
			{
				Self->bScanAgain = false;
				Self->Rescan();
			}
		});
	});
}

void UQuintLibrary::AddFolder()
{
#if PLATFORM_WINDOWS
	HWND Owner = nullptr;
	if (const TSharedPtr<SWindow> Window = FSlateApplication::Get().GetActiveTopLevelWindow())
	{
		if (Window->GetNativeWindow()) Owner = static_cast<HWND>(Window->GetNativeWindow()->GetOSWindowHandle());
	}
	FString Picked;
	const bool bCom = FPlatformMisc::CoInitialize();
	IFileOpenDialog* Dialog = nullptr;
	if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&Dialog))))
	{
		DWORD Options = 0;
		Dialog->GetOptions(&Options);
		Dialog->SetOptions(Options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
		Dialog->SetTitle(L"Choose a music folder");
		IShellItem* Item = nullptr;
		if (SUCCEEDED(Dialog->Show(Owner)) && SUCCEEDED(Dialog->GetResult(&Item)))
		{
			PWSTR Path = nullptr;
			if (SUCCEEDED(Item->GetDisplayName(SIGDN_FILESYSPATH, &Path)))
			{
				Picked = Path;
				CoTaskMemFree(Path);
			}
			Item->Release();
		}
		Dialog->Release();
	}
	if (bCom) FPlatformMisc::CoUninitialize();
	if (Picked.IsEmpty()) return;
	FPaths::NormalizeDirectoryName(Picked);
	Data->Folders.AddUnique(Picked);
	Save();
	Rescan();
	OnChanged.Broadcast();
#endif
}

void UQuintLibrary::RemoveFolder(const FString& Folder)
{
	Data->Folders.Remove(Folder);
	Save();
	Rescan();
	OnChanged.Broadcast();
}

void UQuintLibrary::Load(TSharedPtr<FQuintSong> Song, TFunction<void(TSharedPtr<FQuintLoadedSong>)> Done)
{
	Async(EAsyncExecution::Thread, [Song, Done = MoveTemp(Done)]() mutable
	{
		TSharedPtr<FQuintLoadedSong> Loaded = MakeShared<FQuintLoadedSong>();
		Loaded->Song = Song;
		FQuintPackage Package;
		Loaded->Error = Package.Open(Song->Package);
		if (Loaded->Error.IsEmpty() && Package.LoadChart(*Song, Loaded->Chart, Loaded->Error))
		{
			Loaded->Audio = Package.LoadAudio(*Song, 0, 0, Loaded->Error);
		}
		AsyncTask(ENamedThreads::GameThread, [Loaded, Done = MoveTemp(Done)] { Done(Loaded); });
	});
}

void UQuintLibrary::LoadPreview(TSharedPtr<FQuintSong> Song, TFunction<void(TSharedPtr<FQuintPcm>)> Done)
{
	Async(EAsyncExecution::Thread, [Song, Done = MoveTemp(Done)]() mutable
	{
		TSharedPtr<FQuintPcm> Pcm;
		FQuintPackage Package;
		FString Error;
		if (Package.Open(Song->Package).IsEmpty()) Pcm = Package.LoadAudio(*Song, Song->Length * 0.35, 20, Error);
		AsyncTask(ENamedThreads::GameThread, [Pcm, Done = MoveTemp(Done)] { Done(Pcm); });
	});
}

void UQuintLibrary::LoadArt(TSharedPtr<FQuintSong> Song, TFunction<void(UTexture2D*)> Done)
{
	const FString Key = Song->Key();
	if (const TObjectPtr<UTexture2D>* Known = Art.Find(Key))
	{
		Done(*Known);
		return;
	}
	Async(EAsyncExecution::ThreadPool, [Song, Key, Weak = TWeakObjectPtr<UQuintLibrary>(this), Done = MoveTemp(Done)]() mutable
	{
		FQuintArtwork Artwork;
		FQuintPackage Package;
		const bool bFound = Package.Open(Song->Package).IsEmpty() && Package.LoadArtwork(*Song, Artwork);
		AsyncTask(ENamedThreads::GameThread, [=, Artwork = MoveTemp(Artwork), Done = MoveTemp(Done)]
		{
			UQuintLibrary* Self = Weak.Get();
			if (!Self) return;
			UTexture2D* Texture = bFound ? Quint::CreateArtTexture(Artwork) : nullptr;
			Self->Art.Add(Key, Texture);
			Done(Texture);
		});
	});
}

FString UQuintLibrary::ScoreKey(const FQuintSong& Song, int32 Part, int32 Level)
{
	return FString::Printf(TEXT("%s|%s|%s"), *Song.Key(), Quint::PartNames[Part], Quint::LevelNames[Level]);
}

int32 UQuintLibrary::RecordScore(const FString& Key, const FQuintScore& Score)
{
	FQuintRecord& Record = Data->Records.FindOrAdd(Key);
	++Record.Plays;
	int32 Place = 0;
	while (Place < Record.Top.Num() && Record.Top[Place].Score >= Score.Score) ++Place;
	if (Place < FQuintRecord::Kept)
	{
		Record.Top.Insert(Score, Place);
		Record.Top.SetNum(FMath::Min(Record.Top.Num(), FQuintRecord::Kept));
	}
	Save();
	return Place < FQuintRecord::Kept ? Place : INDEX_NONE;
}

void UQuintLibrary::Save() const
{
	// The screenshot tour changes settings as it goes; the player's own stay as they were.
	if (!Data->bVolatile && !FParse::Param(FCommandLine::Get(), TEXT("QuintShots"))) UGameplayStatics::SaveGameToSlot(Data, SaveSlot, 0);
}
