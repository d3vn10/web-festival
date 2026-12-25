#include "QuintGame.h"

#include "Engine/GameViewportClient.h"
#include "Engine/Texture2D.h"
#include "Framework/Application/IInputProcessor.h"
#include "Framework/Application/SlateApplication.h"
#include "GameFramework/GameUserSettings.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/SpectatorPawn.h"
#include "Kismet/KismetSystemLibrary.h"
#include "QuintMusic.h"
#include "QuintStage.h"
#include "QuintUI.h"
#include "QuintVoice.h"
#include "QuintWidgets.h"
#include "UnrealClient.h"

namespace
{
	/** Sees keys before any widget does, so a focused button can never swallow a note. */
	class FQuintKeys : public IInputProcessor
	{
	public:
		explicit FQuintKeys(AQuintGame* InGame) : Game(InGame) {}
		virtual void Tick(const float, FSlateApplication&, TSharedRef<ICursor>) override {}
		virtual bool HandleKeyDownEvent(FSlateApplication&, const FKeyEvent& Event) override
		{
			return Game.IsValid() && !Event.IsAltDown() && Game->KeyDown(Event.GetKey(), Event.IsRepeat());
		}
		virtual bool HandleKeyUpEvent(FSlateApplication&, const FKeyEvent& Event) override
		{
			return Game.IsValid() && Game->KeyUp(Event.GetKey());
		}
		virtual const TCHAR* GetDebugName() const override { return TEXT("Quint"); }

	private:
		TWeakObjectPtr<AQuintGame> Game;
	};
}

AQuintGame::AQuintGame()
{
	PrimaryActorTick.bCanEverTick = true;
	DefaultPawnClass = nullptr;
	Music = CreateDefaultSubobject<UQuintMusic>("Music");
	Voice = CreateDefaultSubobject<UQuintVoice>("Voice");
}

void AQuintGame::BeginPlay()
{
	Super::BeginPlay();
	Library = GetGameInstance()->GetSubsystem<UQuintLibrary>();
	bAutoPlay = FParse::Param(FCommandLine::Get(), TEXT("QuintAutoPlay"));

	Party = MakeUnique<FQuintParty>(IQuintLink::Make());
	Party->OnVoice = [this](uint64 From, const TArray<int16>& Samples) { Voice->Hear(From, Samples, IQuintLink::VoiceRate); };
	Party->OnAttack = [this](EQuintPower Power, uint32 Seed, EQuintPower& Stolen)
	{
		if (!IsLive() || !bOnlineRound || bWatching) return FQuintRun::EOutcome::NothingToSteal;
		return Run.Suffer(Power, Seed, SongTime(), &Stolen);
	};
	Party->OnGain = [this](EQuintPower Power) { if (IsLive() && bOnlineRound && !bWatching) Run.Gain(Power, SongTime()); };
	Party->OnNews = [this](const FQuintNews& News)
	{
		if (!IsLive() || !bOnlineRound) return;
		const bool bMe = News.To == Party->Me(), bMine = News.From == Party->Me();
		const TCHAR* Result = News.Outcome == FQuintRun::EOutcome::Blocked ? TEXT("  BLOCKED") : News.Outcome == FQuintRun::EOutcome::NothingToSteal ? TEXT("  NOTHING TO TAKE") : TEXT("");
		Tell(TArray<FNews::FPart>{ { bMine ? FString(TEXT("YOU")) : Party->NameOf(News.From), !bMine }, { FString::Printf(TEXT("  >  %s  >  "), Quint::Powers[int32(News.Power)].Name) },
			{ bMe ? FString(TEXT("YOU")) : Party->NameOf(News.To), !bMe }, { Result } }, bMe ? FLinearColor(1.f, 0.12f, 0.3f) : bMine ? FLinearColor(0.1f, 1.f, 0.65f) : FLinearColor(0.6f, 0.7f, 0.85f));
	};

	ArtTextures.Add(MakeSoftDot());
	TUniquePtr<FSlateBrush>& Soft = Brushes.Add("soft", MakeUnique<FSlateBrush>());
	Soft->SetResourceObject(ArtTextures.Last());
	Soft->ImageSize = FVector2D(64, 64);
	Soft->DrawAs = ESlateBrushDrawType::Image;
	// Ready before the first note, so nothing loads in the middle of a song.
	for (const TCHAR* Name : { TEXT("judge_perfect"), TEXT("judge_great"), TEXT("judge_good"), TEXT("judge_miss"), TEXT("mult_2"), TEXT("mult_3"), TEXT("mult_4"),
		TEXT("count_1"), TEXT("count_2"), TEXT("count_3"), TEXT("count_go") }) Art(Name);

	Stage = GetWorld()->SpawnActor<AQuintStage>();
	Stage->Build(SNew(SQuintScoreScreen, this));
	Root = SNew(SQuintRoot, this);
	GetWorld()->GetGameViewport()->AddViewportWidgetContent(Root.ToSharedRef());

	if (APlayerController* Player = GetWorld()->GetFirstPlayerController())
	{
		Player->SetViewTarget(Stage);
		Player->SetShowMouseCursor(true);
		Player->SetInputMode(FInputModeGameAndUI().SetHideCursorDuringCapture(false));
	}
	Input = MakeShared<FQuintKeys>(this);
	FSlateApplication::Get().RegisterInputPreProcessor(Input);
	FocusHandle = FSlateApplication::Get().OnApplicationActivationStateChanged().AddWeakLambda(this, [this](bool bActive)
	{
		if (bActive || Screen != EQuintScreen::Playing || bAutoPlay) return;
		// A shared round cannot wait, but the key-up events will go to another window.
		bOnlineRound ? LetGo() : Pause();
	});
	Library->OnChanged.AddWeakLambda(this, [this]
	{
		if (!Selected && Library->Songs.Num()) Select(Library->Songs[0]);
		SharedKey.Reset();
		if (Root) Root->LibraryChanged();
	});
	if (!Library->IsScanning() && Library->Songs.Num()) Selected = Library->Songs[0];

	FParse::Value(FCommandLine::Get(), TEXT("QuintRoom="), RoomRole);
	if (FParse::Param(FCommandLine::Get(), TEXT("QuintShots")))
	{
		CaptureStep = 0;
		bAutoPlay = true;
	}
	ApplySettings(true);
	Go(EQuintScreen::Title);
}

void AQuintGame::EndPlay(const EEndPlayReason::Type Reason)
{
	if (FSlateApplication::IsInitialized())
	{
		FSlateApplication::Get().UnregisterInputPreProcessor(Input);
		FSlateApplication::Get().OnApplicationActivationStateChanged().Remove(FocusHandle);
	}
	if (Root && GetWorld()->GetGameViewport()) GetWorld()->GetGameViewport()->RemoveViewportWidgetContent(Root.ToSharedRef());
	Root.Reset();
	Party.Reset();
	Music->Halt();
	Super::EndPlay(Reason);
}

/** A round glow that fades to nothing, which the supplied art does not have. */
UTexture2D* AQuintGame::MakeSoftDot()
{
	constexpr int32 Side = 64;
	TArray<uint8> Pixels;
	for (int32 Index = 0; Index < Side * Side; ++Index)
	{
		const double Out = FVector2D(Index % Side - 31.5, Index / Side - 31.5).Size() / 31.5;
		const uint8 Alpha = uint8(255 * FMath::Pow(FMath::Max(0.0, 1 - Out), 2.2));
		Pixels.Append({ 255, 255, 255, Alpha });
	}
	UTexture2D* Texture = UTexture2D::CreateTransient(Side, Side, PF_B8G8R8A8, "Soft", Pixels);
	Texture->NeverStream = true;
	Texture->SRGB = true;
	Texture->UpdateResource();
	return Texture;
}

const FSlateBrush* AQuintGame::Art(FName Name)
{
	if (const TUniquePtr<FSlateBrush>* Known = Brushes.Find(Name)) return Known->Get();
	const FString Text = Name.ToString();
	UTexture2D* Texture = LoadObject<UTexture2D>(nullptr, *FString::Printf(TEXT("/Game/Art/%s.%s"), *Text, *Text));
	ArtTextures.Add(Texture);
	TUniquePtr<FSlateBrush>& Brush = Brushes.Add(Name, MakeUnique<FSlateBrush>());
	Brush->SetResourceObject(Texture);
	if (Texture) Brush->ImageSize = FVector2D(Texture->GetImportedSize()); // GetSizeX is a square placeholder until the texture is built
	Brush->DrawAs = Texture ? ESlateBrushDrawType::Image : ESlateBrushDrawType::NoDrawType;
	return Brush.Get();
}

// ---------------------------------------------------------------- flow

void AQuintGame::Go(EQuintScreen Next)
{
	const EQuintScreen Before = Screen;
	Screen = Next;
	if (Next != EQuintScreen::Songs) StopPreview();
	if (Next == EQuintScreen::Songs || Next == EQuintScreen::Title || Next == EQuintScreen::Online || Next == EQuintScreen::Room)
	{
		Music->Halt();
		Loaded.Reset();
		bOnlineRound = bWatching = false;
	}
	if (Next == EQuintScreen::Online) Party->Link->Search();
	const bool bSamePlace = Next == Before || (Next == EQuintScreen::Paused && Before == EQuintScreen::Playing) || (Next == EQuintScreen::Playing && Before == EQuintScreen::Paused);
	ShownAt = Clock + Root->Change(Before, Next, bSamePlace);
}

void AQuintGame::OpenSettings(bool bOpen)
{
	bSettings = bOpen;
	ListeningPad = INDEX_NONE;
	if (!bOpen) Library->Save();
	Message.Reset();
	ShownAt = Clock;
	Root->Refresh();
}

void AQuintGame::ExitGame()
{
	UKismetSystemLibrary::QuitGame(this, nullptr, EQuitPreference::Quit, false);
}

void AQuintGame::LeaveSongs()
{
	Go(Party->InRoom() ? EQuintScreen::Room : EQuintScreen::Title);
}

void AQuintGame::PlaySelected()
{
	if (!Selected || Screen == EQuintScreen::Loading) return;
	if (!Selected->NoteCounts[Save().Part][Save().Level])
	{
		Message = TEXT("This song has no chart for that part and difficulty.");
		return;
	}
	Message.Reset();
	Library->Save();
	if (Party->InRoom())
	{
		Party->Change([this](FQuintRoom& Room)
		{
			Room.Song = Selected->Key();
			Room.Title = Selected->Title;
			Room.Artist = Selected->Artist;
			Room.Part = uint8(Save().Part);
			Room.Level = uint8(Save().Level);
			Room.Notes = Selected->NoteCounts[Room.Part][Room.Level];
		});
		Go(EQuintScreen::Room);
		return;
	}
	RunPart = Save().Part;
	RunLevel = Save().Level;
	bOnlineRound = bWatching = false;
	LoadRound([this] { BeginRun(); });
}

/** Shows the loading screen while Selected is read. */
void AQuintGame::LoadRound(TFunction<void()> Ready)
{
	Loaded.Reset();
	Go(EQuintScreen::Loading);
	const int32 Serial = ++LoadSerial;
	Library->Load(Selected, [this, Weak = TWeakObjectPtr<AQuintGame>(this), Serial, Ready = MoveTemp(Ready)](TSharedPtr<FQuintLoadedSong> Result)
	{
		if (!Weak.IsValid() || Serial != LoadSerial || Screen != EQuintScreen::Loading) return;
		if (!Result->Error.IsEmpty())
		{
			Message = Result->Error;
			if (bOnlineRound && !bWatching) Party->SetStatus([this](FQuintStatus& S) { S.Left = Party->Room.Round; });
			Go(bOnlineRound ? EQuintScreen::Room : EQuintScreen::Songs);
			return;
		}
		Loaded = Result;
		Ready();
	});
}

void AQuintGame::Prepare(FQuintRun& Target, uint64 Player, int32 Part, int32 Level) const
{
	const TArray<FQuintNote>& Notes = Loaded->Chart.Notes[Part][Level];
	const double Length = FMath::Max3(Loaded->Audio->Duration(), Loaded->Chart.Length, Notes.Num() ? Notes.Last().Time + 1 : 0);
	// Each player earns different abilities, and everyone else can work out which.
	const uint32 Seed = HashCombineFast(Party->Room.Seed, uint32(Player ^ Player >> 32));
	Target.Begin(Notes, Level, Length, bOnlineRound && Party->Room.Mode == EQuintMode::Battle, Seed);
}

void AQuintGame::BeginRun()
{
	Prepare(Run, bWatching ? WatchedId : Party->Me(), RunPart, RunLevel);
	Rivals.Reset();
	if (bOnlineRound) for (const FQuintStanding& Player : Party->Standings)
	{
		if (Player.Id == Party->Me() || (bWatching && Player.Id == WatchedId)) continue;
		FRival& Rival = Rivals.AddDefaulted_GetRef();
		Rival.Id = Player.Id;
		Prepare(Rival.Run, Player.Id, Player.Part, Player.Level);
	}
	// Boosts and attacks make battle scores a different game.
	bRecorded = (!bAutoPlay || CaptureStep >= 0) && !bWatching && !(bOnlineRound && Party->Room.Mode == EQuintMode::Battle);
	const FQuintScore* Best = Save().Best(UQuintLibrary::ScoreKey(*Loaded->Song, RunPart, RunLevel));
	OldBest = Best ? Best->Score : 0;
	Place = INDEX_NONE;
	ShownScore = 0;
	ShownStreak = LostStreak = 0;
	ScoreAt = StreakAt = StreakLostAt = MilestoneAt = BestAt = -10;
	Finale.At = -100;
	for (FPadFeedback& Pad : PadFeedback) Pad = FPadFeedback();
	ShownMultiplier = 1;
	MultiplierAt = -10;
	Feed.Reset();
	bNewBest = false;
	Stage->Configure(Save(), RunLevel);
	Stage->StartRun();
	// Spectators run a little late, so what the player did has time to arrive.
	constexpr double WatchDelay = 0.8;
	Music->Play(Loaded->Audio, !bOnlineRound ? -Quint::LeadIn : Party->RoundTime() - (bWatching ? WatchDelay : 0));
	Go(EQuintScreen::Playing);
}

void AQuintGame::Restart()
{
	if (Loaded && !bOnlineRound) BeginRun();
}

void AQuintGame::Pause()
{
	if (Screen != EQuintScreen::Playing) return;
	if (bOnlineRound) LetGo();
	else Music->SetPaused(true);
	PauseChoice = 0;
	Go(EQuintScreen::Paused);
}

void AQuintGame::Resume()
{
	if (Screen != EQuintScreen::Paused) return;
	Go(EQuintScreen::Playing);
	if (bOnlineRound) return;
	Music->SetPaused(false);
	// Keys let go while paused end their holds now.
	for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
	{
		if (!Held[Pad]) Run.Release(Pad, SongTime());
	}
}

void AQuintGame::LetGo()
{
	for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
	{
		Held[Pad] = 1;
		PadUp(Pad, 0);
	}
	bTalkKey = false;
}

void AQuintGame::QuitRound()
{
	++LoadSerial;
	if (bOnlineRound && bWatching) Party->Unfollow();
	else if (bOnlineRound) Party->SetStatus([this](FQuintStatus& S) { S.Left = Party->Room.Round; });
	Go(bOnlineRound && Party->InRoom() ? EQuintScreen::Room : bOnlineRound ? EQuintScreen::Online : EQuintScreen::Songs);
}

void AQuintGame::Finish()
{
	Music->Halt();
	if (bOnlineRound && !bWatching) Party->Report(Run, SongTime(), true);
	if (bRecorded)
	{
		FQuintScore Score;
		Score.Score = Run.Score;
		Score.Accuracy = Run.FinalAccuracy();
		Score.BestStreak = Run.BestStreak;
		Score.Rank = Run.Rank();
		Score.bFullCombo = Run.IsFullCombo();
		Score.bAllPerfect = Run.IsAllPerfect();
		Score.Date = FDateTime::Now();
		Place = Library->RecordScore(UQuintLibrary::ScoreKey(*Loaded->Song, RunPart, Run.Level), Score);
		bNewBest = Place == 0;
	}
	Go(EQuintScreen::Results);
	if (!bWatching) Celebrate(Run.Level, Run.IsFullCombo(), Run.IsAllPerfect(), Run.Score, Run.Rank());
}

FString AQuintGame::BestLine() const
{
	if (!bRecorded) return FString();
	if (!OldBest) return TEXT("FIRST SCORE ON THIS CHART");
	const FString Apart = FString::FormatAsNumber(FMath::Abs(Run.Score - OldBest));
	if (Run.Score > OldBest) return FString::Printf(TEXT("NEW BEST   +%s"), *Apart);
	return Run.Score == OldBest ? FString(TEXT("LEVEL WITH YOUR BEST")) : FString::Printf(TEXT("%s SHORT OF YOUR BEST"), *Apart);
}

void AQuintGame::Celebrate(int32 Level, bool bFull, bool bPerfect, int32 Score, const FString& Rank)
{
	Finale.At = ShownAt;
	Finale.Level = Level;
	Finale.bFull = bFull;
	Finale.bPerfect = bPerfect;
	Finale.Score = Score;
	Finale.Rank = Rank;
	Finale.Song = Loaded->Song->Title;
	ShownAt = Finale.At + Finale.Seconds() - 0.35;
}

void AQuintGame::SkipFinale()
{
	if (Clock < Finale.At + 0.7) return; // the player may still be hitting keys from the song
	Finale.At = FMath::Min(Finale.At, Clock - Finale.Seconds() + 0.35);
	ShownAt = FMath::Min(ShownAt, Clock);
}

// ---------------------------------------------------------------- playing together

void AQuintGame::Tell(TArray<FNews::FPart> Parts, FLinearColor Color)
{
	Feed.Add({ MoveTemp(Parts), Color, Clock });
	if (Feed.Num() > 4) Feed.RemoveAt(0);
}

void AQuintGame::FindSharedSong()
{
	const FQuintRoom& Room = Party->Room;
	const FString Wanted = FString::Printf(TEXT("%s|%d|%d|%d"), *Room.Song, Room.Part, Room.Level, Room.Notes);
	if (Wanted == SharedKey) return;
	SharedKey = Wanted;
	SharedSong.Reset();
	// The same package may have another file name on this PC.
	for (const TSharedPtr<FQuintSong>& Song : Library->Songs)
	{
		if (Room.Song.IsEmpty() || Song->NoteCounts[Room.Part][Room.Level] != Room.Notes) continue;
		if (Song->Key() == Room.Song) { SharedSong = Song; break; }
		if (!SharedSong && Song->Title == Room.Title && Song->Artist == Room.Artist) SharedSong = Song;
	}
	const TSharedPtr<FQuintSong> Song = SharedSong;
	Party->SetStatus([&](FQuintStatus& S)
	{
		S.bHasSong = Song.IsValid();
		S.Part = uint8(Save().Part);
		S.Level = uint8(Save().Level);
		for (int32 Try = 0; Song && Try < Quint::NumParts * Quint::NumLevels && !Song->NoteCounts[S.Part][S.Level]; ++Try)
		{
			S.Level = (S.Level + 1) % Quint::NumLevels;
			if (!S.Level) S.Part = (S.Part + 1) % Quint::NumParts;
		}
	});
	++Party->Version;
}

void AQuintGame::TickOnline()
{
	IQuintLink& Link = *Party->Link;
	Party->Tick();
	// The local connection speaks a test tone. Over Steam this would open the real microphone.
	if (RoomRole == TEXT("host") && bAutoPlay && FParse::Param(FCommandLine::Get(), TEXT("QuintLocal"))) bTalkKey = IsLive() && SongTime() > 1;
	const bool bCanTalk = Party->InRoom() && Save().VoiceMode > 0 && (Save().VoiceMode == 2 || bTalkKey);
	Link.Talk(bCanTalk);

	if (!Link.Notice.IsEmpty())
	{
		Message = Link.Notice;
		Link.Notice.Reset();
		++Party->Version;
	}
	if (Link.Invitation.bAccepted) AnswerInvitation(true);

	const bool bInRoom = Party->InRoom();
	if (bInRoom != bWasInRoom)
	{
		bWasInRoom = bInRoom;
		LoadedRound = StartedRound = 0;
		SharedKey.Reset();
		if (bInRoom)
		{
			Message.Reset();
			++LoadSerial;
			Go(EQuintScreen::Room);
		}
		else if (bOnlineRound || Screen == EQuintScreen::Room || Screen == EQuintScreen::Songs) Go(EQuintScreen::Online);
	}
	if (bInRoom)
	{
		FindSharedSong();
		const FQuintRoom& Room = Party->Room;
		if (Party->ShouldPlay() && LoadedRound != Room.Round)
		{
			// The round starts for everyone at once, whatever this player was looking at.
			LoadedRound = Room.Round;
			if (bSettings) OpenSettings(false);
			const FQuintStanding* Me = Party->Standings.FindByPredicate([this](const FQuintStanding& S) { return S.Id == Party->Me(); });
			if (!SharedSong || !Me) Party->SetStatus([&](FQuintStatus& S) { S.Left = Room.Round; });
			else
			{
				Selected = SharedSong;
				RunPart = Me->Part;
				RunLevel = Me->Level;
				bOnlineRound = true;
				bWatching = false;
				Message.Reset();
				LoadRound([this] { Party->SetStatus([this](FQuintStatus& S) { S.Loaded = Party->Room.Round; }); });
			}
		}
		if (Screen == EQuintScreen::Loading && bOnlineRound && !bWatching)
		{
			if (!Party->ShouldPlay())
			{
				Message = TEXT("The round started without you.");
				++LoadSerial;
				Go(EQuintScreen::Room);
			}
			else if (Loaded && Room.Phase == EQuintPhase::Playing && StartedRound != Room.Round)
			{
				StartedRound = Room.Round;
				BeginRun();
			}
		}
		if (bWatching && IsLive())
		{
			const FQuintStanding* Player = Party->Standings.FindByPredicate([this](const FQuintStanding& S) { return S.Id == WatchedId; });
			if (Room.Phase == EQuintPhase::Lobby)
			{
				// Let the replay reach the end the player reached.
				if (SongTime() >= Party->Feed(WatchedId).Until) { Finish(); bWatching = false; }
			}
			else if (!Player || Player->bLeft) WatchNext(1);
		}
	}
	RefreshLists();
	if (Link.Invitation.Room != ShownInvitation)
	{
		ShownInvitation = Link.Invitation.Room;
		Root->Refresh();
	}
	if (ShownVersion != Party->Version && Root && !bSettings)
	{
		ShownVersion = Party->Version;
		if (Screen == EQuintScreen::Online || Screen == EQuintScreen::Room || (Screen == EQuintScreen::Results && bOnlineRound)) Root->Refresh();
	}
}

/** Keeps the friends and the open rooms current while they are on screen. */
void AQuintGame::RefreshLists()
{
	if (Clock < ListsAt || (Screen != EQuintScreen::Online && Screen != EQuintScreen::Room)) return;
	ListsAt = Clock + 1;
	IQuintLink& Link = *Party->Link;
	if (Screen == EQuintScreen::Online && Clock > SearchAt)
	{
		SearchAt = Clock + 6;
		Link.Search();
	}
	TArray<FQuintFriend> Now;
	Link.Friends(Now);
	FString Seen = Link.Problem() + (Link.IsBusy() ? TEXT("*") : TEXT(""));
	for (const FQuintListing& Room : Link.Rooms)
	{
		Seen += FString::Printf(TEXT("|%llu %d"), Room.Room, Room.Players);
		for (const auto& Tag : Room.Tags) Seen += Tag.Value;
	}
	if (Now == Friends && Seen == SeenRooms) return;
	Friends = MoveTemp(Now);
	SeenRooms = Seen;
	++Party->Version;
}

bool AQuintGame::CanWatch() const
{
	return Party->Room.Phase == EQuintPhase::Playing && SharedSong && !Party->ShouldPlay()
		&& Party->Standings.ContainsByPredicate([](const FQuintStanding& S) { return !S.Live.bDone && !S.bLeft; });
}

void AQuintGame::WatchRound(uint64 Id)
{
	if (!CanWatch()) return;
	if (!Id) for (const FQuintStanding& Player : Party->Ranking()) if (!Player.Live.bDone && !Player.bLeft) { Id = Player.Id; break; }
	Selected = SharedSong;
	bOnlineRound = bWatching = true;
	LoadRound([this, Id] { if (Party->Room.Phase == EQuintPhase::Playing) { Party->Follow(); BeginWatch(Id); } else Go(EQuintScreen::Room); });
}

void AQuintGame::BeginWatch(uint64 Id)
{
	const FQuintStanding* Player = Party->Standings.FindByPredicate([=](const FQuintStanding& S) { return S.Id == Id; });
	if (!Player) { Go(EQuintScreen::Room); return; }
	RunPart = Player->Part;
	RunLevel = Player->Level;
	Replayed = 0;
	WatchedId = Id;
	BeginRun();
}

void AQuintGame::WatchNext(int32 Step)
{
	const TArray<FQuintStanding>& All = Party->Standings;
	const int32 At = All.IndexOfByPredicate([this](const FQuintStanding& S) { return S.Id == WatchedId; });
	for (int32 Try = 1; Try <= All.Num(); ++Try)
	{
		const FQuintStanding& Next = All[((At + Step * Try) % All.Num() + All.Num()) % All.Num()];
		if (Next.Live.bDone || Next.bLeft) continue;
		if (Next.Id != WatchedId) BeginWatch(Next.Id);
		return;
	}
}

void AQuintGame::UsePower()
{
	if (!Run.Stored.Num()) return;
	const bool bSelf = Quint::Powers[int32(Run.Stored[0])].bSelf;
	if (!bSelf && !Party->Target()) return;
	const EQuintPower Power = Run.UsePower(SongTime());
	if (bSelf) Tell(FString(TEXT("YOU  >  ")) + Quint::Powers[int32(Power)].Name, FLinearColor(0.1f, 1.f, 0.65f));
	else Party->Attack(Power);
}

void AQuintGame::AnswerInvitation(bool bJoin)
{
	const uint64 Room = Party->Link->Invitation.Room;
	Party->Link->Invitation = {};
	if (bJoin && Room && Room != Party->Link->Room())
	{
		++LoadSerial;
		bSettings = false;
		if (Party->InRoom()) Party->Leave();
		Go(EQuintScreen::Online);
		Party->Link->Join(Room);
	}
	else Root->Refresh();
}

// ---------------------------------------------------------------- song selection

void AQuintGame::Select(TSharedPtr<FQuintSong> Song)
{
	if (!Song) return;
	const bool bChanged = Song != Selected;
	Selected = Song;
	Message.Reset();
	if (!Song->HasPart(Save().Part))
	{
		for (int32 Part = 0; Part < Quint::NumParts; ++Part)
		{
			if (Song->HasPart(Part)) { Save().Part = Part; break; }
		}
	}
	if (bChanged && Screen == EQuintScreen::Songs)
	{
		StopPreview();
		PreviewAt = Clock + 0.55; // wait for the player to settle on a song
	}
}

void AQuintGame::SetPart(int32 Part)
{
	if (Selected && Selected->HasPart(Part)) Save().Part = Part;
	Message.Reset();
}

void AQuintGame::SetLevel(int32 Level)
{
	Save().Level = Level;
	Message.Reset();
}

void AQuintGame::TogglePreview()
{
	if (bPreviewing) StopPreview();
	else StartPreview();
}

void AQuintGame::StartPreview()
{
	PreviewAt = 0;
	if (!Selected) return;
	const int32 Serial = ++LoadSerial;
	Library->LoadPreview(Selected, [this, Weak = TWeakObjectPtr<AQuintGame>(this), Serial](TSharedPtr<FQuintPcm> Pcm)
	{
		if (!Weak.IsValid() || Serial != LoadSerial || Screen != EQuintScreen::Songs || !Pcm) return;
		bPreviewing = true;
		PreviewEnds = Clock + Pcm->Duration();
		Music->Play(Pcm, Pcm->StartTime);
	});
}

void AQuintGame::StopPreview()
{
	PreviewAt = 0;
	if (!bPreviewing) return;
	bPreviewing = false;
	Music->Halt();
}

// ---------------------------------------------------------------- settings

void AQuintGame::ApplySettings(bool bVideo)
{
	const UQuintSave& S = Save();
	// The screenshot tour is silent unless asked for sound.
	const bool bSilent = CaptureStep >= 0 && !FParse::Param(FCommandLine::Get(), TEXT("QuintSound"));
	Music->SetLevel(S.bMuted || bSilent ? 0 : S.Volume);
	Voice->SetLevel(bSilent ? 0 : S.VoiceVolume);
	Stage->Configure(S, RunLevel);
	QuintUi::Motion.bCalm = S.bReducedMotion;
	if (UGameUserSettings* Video = bVideo ? GEngine->GetGameUserSettings() : nullptr)
	{
		const bool bResize = CaptureStep < 0; // the screenshot tour keeps the size given on the command line
		if (bResize) Video->SetFullscreenMode(S.bFullscreen ? EWindowMode::WindowedFullscreen : EWindowMode::Windowed);
		if (bResize && S.bFullscreen) Video->SetScreenResolution(Video->GetDesktopResolution());
		else if (bResize && Video->GetScreenResolution() == Video->GetDesktopResolution()) Video->SetScreenResolution(FIntPoint(1600, 900));
		static const int32 Tiers[] = { 0, 1, 2 };
		Video->SetOverallScalabilityLevel(Tiers[FMath::Clamp(S.Quality, 0, 2)]);
		Video->SetVSyncEnabled(false);
		if (bResize) Video->ApplySettings(false);
		else Video->ApplyNonResolutionSettings();
	}
}

// ---------------------------------------------------------------- input

void AQuintGame::PadDown(int32 Pad, int32 Finger)
{
	const bool bAgain = Held[Pad] != 0;
	Held[Pad] |= 1 << Finger;
	if (Screen != EQuintScreen::Playing || bAutoPlay || bWatching) return;
	// A pad's second key strikes it again, so fast notes can be shared between two fingers. A sustain stays held.
	if (bAgain && Run.IsHolding(Pad)) return;
	if (bAgain) Run.Release(Pad, SongTime());
	Run.Press(Pad, SongTime());
}

void AQuintGame::PadUp(int32 Pad, int32 Finger)
{
	Held[Pad] &= ~(1 << Finger);
	if (Held[Pad]) return;
	if (IsLive() && !bAutoPlay && !bWatching) Run.Release(Pad, SongTime());
}

bool AQuintGame::KeyDown(const FKey& Key, bool bRepeat)
{
	UQuintSave& S = Save();
	if (bSettings)
	{
		if (ListeningPad == INDEX_NONE)
		{
			if (Key == EKeys::Escape) OpenSettings(false);
			return Key == EKeys::Escape;
		}
		if (bRepeat) return true;
		if ((Key == EKeys::Delete || Key == EKeys::BackSpace) && ListeningPad < PowerSlot && ListeningPad / Quint::NumPads % 2)
		{
			S.KeySet[ListeningPad / (2 * Quint::NumPads)].Slot(ListeningPad % Quint::NumPads, 1) = FKey();
			ListeningPad = INDEX_NONE;
			return true;
		}
		const bool bUsable = !Key.IsModifierKey() && !Key.IsGamepadKey() && !Key.IsMouseButton() && Key != EKeys::Tab && Key != EKeys::Enter;
		if (Key != EKeys::Escape && bUsable)
		{
			int32 Pad = 0, Which = 0;
			const FString Name = Key.GetDisplayName(false).ToString().ToUpper();
			if (ListeningPad >= PowerSlot)
			{
				bool bTaken = false;
				for (int32 Set = 0; Set < UQuintSave::KeySets; ++Set) bTaken |= S.KeysOf(Set).Find(Key, Pad, Which);
				FKey &Mine = ListeningPad == PowerSlot ? S.PowerKey : S.TalkKey, &Other = ListeningPad == PowerSlot ? S.TalkKey : S.PowerKey;
				if (bTaken) Message = Name + TEXT(" already plays a colour. Change that one first.");
				else { if (Other == Key) Other = Mine; Mine = Key; }
			}
			else
			{
				FQuintKeySet& Set = S.KeySet[ListeningPad / (2 * Quint::NumPads)];
				FKey& Mine = Set.Slot(ListeningPad % Quint::NumPads, ListeningPad / Quint::NumPads % 2);
				const bool bFound = Set.Find(Key, Pad, Which);
				if (Key == S.PowerKey || Key == S.TalkKey) Message = Name + (Key == S.PowerKey ? TEXT(" is your ability key. Change that one first.") : TEXT(" is your talk key. Change that one first."));
				// Taking a key that another colour uses swaps the two, unless that would leave the other without any.
				else if (bFound && !Mine.IsValid() && !Which) Message = Name + TEXT(" is the main key of another colour. Change that one first.");
				else { if (bFound) Set.Slot(Pad, Which) = Mine; Mine = Key; }
			}
			ApplySettings(false);
		}
		if (Key == EKeys::Escape || bUsable) ListeningPad = INDEX_NONE;
		return true;
	}
	if (InFinale()) { if (!bRepeat) SkipFinale(); return true; }
	int32 Pad = 0, Finger = 0;
	if (!Keys().Find(Key, Pad, Finger) || !Quint::UsesPad(RunLevel, Pad)) Pad = INDEX_NONE;
	// While choosing a song the same key types into the search box.
	if (Key == S.TalkKey && Party->InRoom() && Screen != EQuintScreen::Songs) { bTalkKey = true; return true; }
	switch (Screen)
	{
	case EQuintScreen::Title:
		if (Key == EKeys::Enter || Key == EKeys::SpaceBar) { Go(EQuintScreen::Songs); return true; }
		return false;
	case EQuintScreen::Playing:
		if (Pad != INDEX_NONE) { if (!bRepeat) PadDown(Pad, Finger); return true; }
		if (bOnlineRound)
		{
			if (bRepeat) return true;
			if (Key == EKeys::Escape) Pause();
			else if (bWatching && (Key == EKeys::Left || Key == EKeys::Right)) WatchNext(Key == EKeys::Left ? -1 : 1);
			else if (!bWatching && Key == S.PowerKey) UsePower();
			else if (!bWatching && Key == EKeys::Tab) Party->NextTarget();
			return true;
		}
		if (Key == EKeys::Escape || Key == EKeys::SpaceBar) { if (!bRepeat) Pause(); return true; }
		return false;
	case EQuintScreen::Paused:
		if (bOnlineRound)
		{
			if (!bRepeat && (Key == EKeys::Escape || Key == EKeys::Enter)) Resume();
			return true;
		}
		if (Pad != INDEX_NONE) Held[Pad] |= 1 << Finger;
		if (Key == EKeys::Up || Key == EKeys::Down) PauseChoice = (PauseChoice + (Key == EKeys::Down ? 1 : 2)) % 3;
		else if (bRepeat) return true;
		else if (Key == EKeys::Escape || Key == EKeys::SpaceBar) Resume();
		else if (Key == EKeys::Enter) PauseChoice == 0 ? Resume() : PauseChoice == 1 ? Restart() : QuitRound();
		return true;
	case EQuintScreen::Loading:
		if (Key == EKeys::Escape) QuitRound();
		return true;
	case EQuintScreen::Results:
		if (bRepeat) return true;
		if (bOnlineRound) { if (Key == EKeys::Escape || Key == EKeys::Enter) Go(EQuintScreen::Room); }
		else if (Key == EKeys::Escape) Go(EQuintScreen::Songs);
		else if (Key == EKeys::Enter) Restart();
		return true;
	case EQuintScreen::Online:
		if (Key == EKeys::Escape) { Go(EQuintScreen::Title); return true; }
		return false;
	case EQuintScreen::Room:
		return Key == EKeys::Escape; // leaving a room is a button, so a stray key cannot do it
	case EQuintScreen::Songs:
		if (Key == EKeys::Escape) { LeaveSongs(); return true; }
		if (Key == EKeys::Enter) { if (!bRepeat) PlaySelected(); return true; }
		if (Key == EKeys::Up || Key == EKeys::Down) { Root->MoveSelection(Key == EKeys::Down ? 1 : -1); return true; }
		if (Key == EKeys::PageUp || Key == EKeys::PageDown) { Root->MoveSelection(Key == EKeys::PageDown ? 9 : -9); return true; }
		return false;
	}
	return false;
}

bool AQuintGame::KeyUp(const FKey& Key)
{
	int32 Pad = 0, Finger = 0;
	if (Key == Save().TalkKey) bTalkKey = false;
	if (!Keys().Find(Key, Pad, Finger)) return false;
	PadUp(Pad, Finger);
	return Screen == EQuintScreen::Playing;
}

// ---------------------------------------------------------------- per frame

double AQuintGame::SongTime() const
{
	return Music->GetTime() - Save().AudioOffsetMs / 1000;
}

double AQuintGame::Beat() const
{
	const TSharedPtr<FQuintSong> Song = Loaded ? Loaded->Song : bPreviewing ? Selected : nullptr;
	const double Length = 60 / FMath::Max(30.0, Song ? Song->Bpm : 100.0);
	const double Time = Song ? Music->GetTime() : Clock;
	return FMath::Frac(FMath::Max(0.0, Time) / Length);
}

float AQuintGame::Loudness(double Band) const
{
	const TArray<float>& Bands = Stage->Spectrum();
	const double Along = FMath::Clamp(Band, 0.0, 1.0) * (Bands.Num() - 1);
	const int32 At = FMath::FloorToInt32(Along);
	if (Loaded || bPreviewing) return FMath::Lerp(Bands[At], Bands[FMath::Min(At + 1, Bands.Num() - 1)], float(Along - At));
	const double Beats = FMath::Exp(-5 * Beat());
	return float(FMath::Clamp(0.26 + 0.16 * FMath::Sin(Clock * 2.1 + Band * 9) + 0.12 * FMath::Sin(Clock * 3.7 - Band * 23) + 0.3 * Beats * (1 - Band), 0.02, 1.0));
}

/** Follows the numbers of the round, so the interface can show them moving. */
void AQuintGame::TickNumbers(float DeltaSeconds)
{
	const double Behind = Run.Score - ShownScore;
	if (FMath::Abs(Behind) < 1) ShownScore = Run.Score;
	else ShownScore += Behind * (1 - FMath::Exp(-DeltaSeconds * 13));
	if (Run.Streak > ShownStreak)
	{
		StreakAt = ScoreAt = Clock;
		if (Run.Streak / 50 > ShownStreak / 50) MilestoneAt = Clock;
	}
	else if (Run.Streak < ShownStreak && ShownStreak >= 10)
	{
		StreakLostAt = Clock;
		LostStreak = ShownStreak;
	}
	ShownStreak = Run.Streak;
	if (bRecorded && OldBest && Run.Score > OldBest && BestAt < 0) BestAt = Clock;
}

void AQuintGame::TickRivals(double Time)
{
	// Their input takes a moment to arrive, so their highways run a little late. A spectator already does.
	constexpr double Delay = 0.35;
	for (FRival& Rival : Rivals)
	{
		const FQuintFeed& Source = Party->Feed(Rival.Id);
		Rival.Time = Time - (bWatching ? 0 : Delay);
		while (Rival.Replayed < Source.Log.Num() && Source.Log[Rival.Replayed].Time <= Rival.Time) Rival.Run.Apply(Source.Log[Rival.Replayed++]);
		Rival.Run.Advance(FMath::Min(Rival.Time, Source.Until));
		for (const FQuintEvent& Event : Rival.Run.Events)
		{
			if (Event.Time < Rival.Time - 0.4) continue;
			Rival.Pads[Event.Pad] = { Event, Clock };
			Rival.Judged = Event.Kind;
			Rival.JudgedAt = Clock;
			if (!Event.IsHit()) Rival.WrongAt = Clock;
		}
		Rival.Run.Events.Reset();
		Rival.Run.PowerEvents.Reset();
	}
}

void AQuintGame::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	Clock += DeltaSeconds;
	Music->UpdateClock(FApp::GetDeltaTime());
	QuintUi::Motion.Clock = Clock;
	QuintUi::Motion.Beat = Save().bReducedMotion ? 0 : float(FMath::Exp(-5 * Beat()));
	Root->Turn();

	if (Screen == EQuintScreen::Songs && !bSettings)
	{
		if (PreviewAt > 0 && Clock >= PreviewAt) StartPreview();
		if (bPreviewing && Clock >= PreviewEnds) StopPreview();
	}
	TickOnline();
	if (IsLive())
	{
		const double Time = SongTime();
		bool bOver = false;
		if (bWatching)
		{
			// Repeat what the player did, and judge misses only as far as their game has told us about.
			const FQuintFeed& Source = Party->Feed(WatchedId);
			while (Replayed < Source.Log.Num() && Source.Log[Replayed].Time <= Time) Run.Apply(Source.Log[Replayed++]);
			const bool bFinished = Run.Advance(FMath::Min(Time, Source.Until));
			Run.Events.RemoveAll([=](const FQuintEvent& Event) { return Event.Time < Time - 0.4; });
			if (bFinished) WatchNext(1); // stays here when nobody else is playing
		}
		else
		{
			// In a shared capture one copy plays badly, so the scores differ.
			if (bAutoPlay && CaptureStep != 22 && !(RoomRole == TEXT("join") && FMath::Fmod(Time, 9.0) > 7.4)) Run.AutoPlay(Time);
			if (bAutoPlay && bOnlineRound && CaptureStep != 22 && CaptureStep != 23 && FMath::Fmod(Time, 2.0) < 0.05) UsePower();
			bOver = Run.Advance(Time);
			if (bOnlineRound) Party->Report(Run, Time, false);
		}
		for (const FQuintEvent& Event : Run.Events)
		{
			Stage->HandleEvent(Event);
			if (Event.Kind == EQuintJudgment::Miss || Event.Kind == EQuintJudgment::HoldLost) Music->Dip();
			PadFeedback[Event.Pad] = { Event, Clock };
		}
		Run.Events.Reset();
		for (const FQuintPowerEvent& Event : Run.PowerEvents)
		{
			const TCHAR* Name = Quint::Powers[int32(Event.Power)].Name;
			if (Event.Kind == FQuintPowerEvent::EKind::Gained) Tell(FString(TEXT("ABILITY READY:  ")) + Name, FLinearColor(1.f, 0.6f, 0.1f));
			if (Event.Kind == FQuintPowerEvent::EKind::Repaired) Tell(TEXT("STRING REPAIRED"), FLinearColor(0.1f, 1.f, 0.65f));
		}
		Run.PowerEvents.Reset();
		if (Run.Multiplier() > ShownMultiplier) MultiplierAt = Clock;
		ShownMultiplier = Run.Multiplier();
		TickNumbers(DeltaSeconds);
		TickRivals(Time);
		if (bOver) Finish();
	}
	const bool bInRound = Screen == EQuintScreen::Playing || Screen == EQuintScreen::Paused;
	Stage->Present(bInRound ? &Run : nullptr, SongTime(), Beat(), *Music, DeltaSeconds);
	if (CaptureStep >= 0) RoomRole.IsEmpty() ? RunCapture(DeltaSeconds) : RunRoomCapture();
}

void AQuintGame::CaptureShot(const FString& Name) const
{
	FScreenshotRequest::RequestScreenshot(FPaths::ProjectSavedDir() / TEXT("Shots") / Name, true, false);
}

void AQuintGame::CaptureCheck(const FString& What, bool bPassed) const
{
	if (bPassed) UE_LOG(LogTemp, Display, TEXT("QUINT tour ok: %s"), *What);
	if (!bPassed) UE_LOG(LogTemp, Error, TEXT("QUINT tour FAILED: %s"), *What);
}

/** X and Y are in the interface's 1920x1080 space. */
void AQuintGame::CaptureClick(double X, double Y)
{
	FSlateApplication& Slate = FSlateApplication::Get();
	const FGeometry& Area = Root->GetCachedGeometry();
	const FVector2D At = Area.LocalToAbsolute(FVector2D(X, Y) / FVector2D(1920, 1080) * Area.GetLocalSize());
	const TSharedPtr<SWindow> Window = Slate.FindWidgetWindow(Root.ToSharedRef());
	const FPointerEvent Down(0, At, At, { EKeys::LeftMouseButton }, EKeys::LeftMouseButton, 0, FModifierKeysState());
	const FPointerEvent Up(0, At, At, {}, EKeys::LeftMouseButton, 0, FModifierKeysState());
	if (Window) Slate.ProcessMouseButtonDownEvent(Window->GetNativeWindow(), Down);
	Slate.ProcessMouseButtonUpEvent(Up);
}

/** Walks through every screen with real key and mouse events, saving a picture of each and checking the result. */
void AQuintGame::RunCapture(float DeltaSeconds)
{
	auto Shot = [this](const TCHAR* Name) { CaptureShot(Name); };
	auto Next = [this](double Wait) { ++CaptureStep; CaptureAt = Clock + Wait; };
	auto Check = [this](const TCHAR* What, bool bPassed) { CaptureCheck(What, bPassed); };
	auto Click = [this](double X, double Y) { CaptureClick(X, Y); };
	auto Key = [](const FKey& Which, bool bDown)
	{
		const FKeyEvent Event(Which, FModifierKeysState(), 0, false, 0, 0);
		bDown ? FSlateApplication::Get().ProcessKeyDownEvent(Event) : FSlateApplication::Get().ProcessKeyUpEvent(Event);
	};
	auto LastJudged = [this] { double At = -10; for (const FPadFeedback& Pad : PadFeedback) At = FMath::Max(At, Pad.At); return At; };
	auto Tap = [&](const FKey& Which) { Key(Which, true); Key(Which, false); };
	if (Clock < CaptureAt) return;
	UQuintSave& S = Save();
	FString Wanted;
	FParse::Value(FCommandLine::Get(), TEXT("QuintSong="), Wanted);
	switch (CaptureStep)
	{
	case 0: Next(6); break;
	case 1: Shot(TEXT("1_title.png")); Next(1); break;
	case 2: Click(742, 965); Check(TEXT("PLAY opens the song list"), Screen == EQuintScreen::Songs); Next(0.13); break;
	case 3: Shot(TEXT("1b_change.png")); CaptureStep = 30; CaptureAt = Clock + 3; break;
	case 30:
		if (Library->IsScanning()) return;
		for (const TSharedPtr<FQuintSong>& Song : Library->Songs)
		{
			if (!Wanted.IsEmpty() && Song->Title.Contains(Wanted)) { Select(Song); break; }
		}
		Tap(EKeys::Down);
		Tap(EKeys::Up);
		S.Part = 0;
		S.Level = 3;
		FParse::Value(FCommandLine::Get(), TEXT("QuintLevel="), S.Level);
		CaptureStep = 4;
		CaptureAt = Clock + 4;
		break;
	case 4: Check(TEXT("a preview plays"), bPreviewing); Shot(TEXT("2_songs.png")); Next(1); break;
	case 5: Click(1610, 82); Check(TEXT("SETTINGS opens"), bSettings); OpenSettings(true); Next(1); break;
	case 6: Shot(TEXT("3_settings.png")); CaptureStep = 31; CaptureAt = Clock + 0.3; break;
	case 31: Click(543, 222); CaptureStep = 32; CaptureAt = Clock + 1; break;
	case 32: Shot(TEXT("3b_notes.png")); CaptureStep = 33; CaptureAt = Clock + 0.3; break;
	case 33: Click(781, 222); CaptureStep = 34; CaptureAt = Clock + 1; break;
	case 34:
		Click(720, 360);
		Check(TEXT("a second key can be set"), ListeningPad == KeySlot(UQuintSave::ExpertKeys, 0, 1));
		Tap(EKeys::Q);
		Check(TEXT("and the other difficulties follow"), S.KeysOf(0).Extra[0] == EKeys::Q && S.KeysOf(1).Extra[0] == EKeys::Q);
		Click(720, 360);
		Tap(EKeys::S);
		Check(TEXT("taking another colour's key swaps the two"), S.KeysOf(2).Extra[0] == EKeys::S && S.KeysOf(2).Main[1] == EKeys::Q);
		S.KeySet[2] = FQuintKeySet();
		S.KeySet[2].Extra[0] = EKeys::Q;
		CaptureStep = 35;
		CaptureAt = Clock + 0.5;
		break;
	case 35: Shot(TEXT("3c_keys.png")); CaptureStep = 36; CaptureAt = Clock + 0.3; break;
	case 36: Click(1019, 222); CaptureStep = 37; CaptureAt = Clock + 1; break;
	case 37: Shot(TEXT("3d_display.png")); CaptureStep = 39; CaptureAt = Clock + 0.3; break;
	case 39: Click(1257, 222); CaptureStep = 7; CaptureAt = Clock + 1; break;
	case 7:
		Tap(EKeys::Escape);
		Check(TEXT("Escape closes settings"), !bSettings);
		S.Stage = 0; S.bCurved = false;
		Stage->Configure(S, RunLevel);
		{
			FQuintScore Old;
			Old.Score = 9000;
			Old.Accuracy = 0.87f;
			Old.BestStreak = 41;
			Old.Rank = TEXT("B");
			Library->RecordScore(UQuintLibrary::ScoreKey(*Selected, S.Part, S.Level), Old);
		}
		Tap(EKeys::Enter);
		Check(TEXT("Enter starts the song"), Screen == EQuintScreen::Loading);
		Next(0);
		break;
	case 8: if (Screen != EQuintScreen::Playing || SongTime() < -1.6) return; Shot(TEXT("4_countdown.png")); Next(1); break;
	case 9: if (Run.Hits < 3) return; Shot(TEXT("5_studio_1x.png")); Next(0.5); break;
	case 10: if (Run.Multiplier() < 4 || Clock - LastJudged() > 0.05) return; Shot(TEXT("6_studio_max.png")); Next(1); break;
	case 11: S.bCurved = true; Stage->Configure(S, RunLevel); Next(1); break;
	case 12: if (Clock - LastJudged() > 0.05) return; Shot(TEXT("7_studio_curved.png")); Next(1); break;
	case 13: S.bCurved = false; S.Stage = 1; Stage->Configure(S, RunLevel); Next(2); break;
	case 14: if (Clock - LastJudged() > 0.05) return; Shot(TEXT("8_rooftop.png")); Next(1); break;
	case 15:
	{
		// Play one tap note with its real key.
		bAutoPlay = false;
		const FQuintRun::FNote* Note = Run.Notes.IsValidIndex(Run.FirstPending) ? &Run.Notes[Run.FirstPending] : nullptr;
		if (!Note || Note->State != FQuintRun::ENote::Pending || SongTime() < Note->Time) return;
		const int32 Judged = Run.Hits + (Note->Duration > 0);
		const int32 Pad = Note->Pad;
		if (Note->Duration > 0) { Run.AutoPlay(SongTime()); return; }
		Run.Release(Pad, SongTime()); // autoplay may still have it down from the note before
		Key(Keys().Main[Pad], true);
		Check(TEXT("a lane key hits its note"), Run.Hits == Judged + 1 && Run.Pressed[Pad]);
		Key(Keys().Main[Pad], false);
		Check(TEXT("letting go releases the pad"), !Run.Pressed[Pad]);
		UE_LOG(LogTemp, Display, TEXT("QUINT frame time %.2f ms, streak %d, misses %d"), FApp::GetDeltaTime() * 1000, Run.Streak, Run.Misses);
		Tap(EKeys::Escape);
		Check(TEXT("Escape pauses"), Screen == EQuintScreen::Paused);
		CaptureTime = SongTime();
		Next(1);
		break;
	}
	case 16: Check(TEXT("the song stands still while paused"), FMath::Abs(SongTime() - CaptureTime) < 0.05); Shot(TEXT("9_paused.png")); Next(1); break;
	case 17: Click(960, 430); Check(TEXT("RESUME continues"), Screen == EQuintScreen::Playing); Next(1); break;
	case 18: Check(TEXT("the song moves on after resuming"), SongTime() > CaptureTime + 0.5); bAutoPlay = true; Finish(); Check(TEXT("the score is kept as a new best"), bNewBest && S.Best(UQuintLibrary::ScoreKey(*Loaded->Song, RunPart, RunLevel))->Score == Run.Score); Next(2.4); break;
	case 19: Shot(TEXT("10_clear.png")); CaptureStep = 38; CaptureAt = Clock + 3.4; break;
	case 38: Shot(TEXT("11_results.png")); CaptureStep = 40; CaptureAt = Clock + 0.4; break;
	// The celebrations, from a clean Easy run to a perfect Expert one
	case 40: case 43: case 46: case 49:
	{
		static const int32 Levels[] = { 0, 2, 3, 3 };
		const int32 Which = (CaptureStep - 40) / 3;
		ShownAt = Clock;
		Celebrate(Levels[Which], true, Which == 3, 123456 * (Which + 1), Which == 3 ? TEXT("S+") : TEXT("S"));
		++CaptureStep;
		CaptureAt = Clock + 1.3;
		break;
	}
	case 41: case 44: case 47: case 50: Shot(*FString::Printf(TEXT("12_finale%d_early.png"), (CaptureStep - 41) / 3)); CaptureAt = Clock + (CaptureStep < 44 ? 1.4 : CaptureStep < 47 ? 1.9 : 3.0); ++CaptureStep; break;
	case 42: case 45: case 48: case 51: Shot(*FString::Printf(TEXT("12_finale%d_late.png"), (CaptureStep - 42) / 3)); CaptureAt = Clock + 0.4; CaptureStep = CaptureStep == 51 ? 52 : CaptureStep + 1; break;
	case 52: Tap(EKeys::SpaceBar); CaptureStep = 53; CaptureAt = Clock + 1.5; break;
	case 53: Check(TEXT("any key ends the celebration"), !InFinale() && Screen == EQuintScreen::Results); CaptureStep = 20; break;
	case 20: Click(1684, 963); Check(TEXT("BACK returns to the songs"), Screen == EQuintScreen::Songs); Next(1); break;
	default: CaptureStep = -1; ExitGame(); break;
	}
}

/** Drives one of several copies of the game through a shared round. The host starts it when -QuintPlayers copies are ready. */
void AQuintGame::RunRoomCapture()
{
	constexpr double RoundEnd = 34; // seconds of the song to play before calling it finished
	auto Next = [this](double Wait) { ++CaptureStep; CaptureAt = Clock + Wait; };
	int32 Mode = 0, Players = 2;
	FString Wanted;
	FParse::Value(FCommandLine::Get(), TEXT("QuintMode="), Mode);
	FParse::Value(FCommandLine::Get(), TEXT("QuintPlayers="), Players);
	FParse::Value(FCommandLine::Get(), TEXT("QuintSong="), Wanted);
	auto Shot = [&](const TCHAR* Name) { CaptureShot(FString::Printf(TEXT("room%d_%s_%s.png"), Mode, *RoomRole, Name)); };
	const bool bHost = RoomRole == TEXT("host"), bWatcher = RoomRole == TEXT("watch");
	// Stand-ins that fill the round up to eight players, to see how the screen copes.
	for (FRival& Rival : Rivals) if (Rival.Id < 100) for (Rival.Run.AutoPlay(Rival.Time); Rival.Time > 0 && FMath::Fmod(Rival.Time + Rival.Id, 7.0) < 0.02;) { Rival.Run.Press(int32(Rival.Id) % 5, Rival.Time); break; }
	if (Clock < CaptureAt) return;
	if (Clock > 130) { CaptureCheck(FString::Printf(TEXT("finished in time (stuck at step %d)"), CaptureStep), false); CaptureStep = -1; ExitGame(); return; }
	switch (CaptureStep)
	{
	case 0: if (Clock < 4 || Library->IsScanning()) return; Next(0); break;
	case 1: CaptureClick(1164, 965); CaptureCheck(TEXT("MULTIPLAYER opens"), Screen == EQuintScreen::Online); Next(bWatcher ? 0 : 2); break;
	case 2:
		if (bHost)
		{
			Shot(TEXT("1_hub"));
			if (FParse::Param(FCommandLine::Get(), TEXT("QuintLocal"))) CaptureClick(319, 958);
			else Party->Create(EQuintMode(Mode), EQuintOpen::Invite); // nobody else should see a test room on Steam
			Next(4);
			break;
		}
		if (!Party->Link->Rooms.Num() || (bWatcher && Party->Link->Rooms[0].Tags.FindRef(TEXT("live")) != TEXT("1"))) return;
		if (!CaptureTime) { CaptureTime = 1; CaptureAt = Clock + 2; return; }
		Shot(TEXT("1_hub"));
		CaptureTime = 0;
		CaptureStep = 21;
		CaptureAt = Clock + 0.5;
		break;
	case 21: CaptureClick(1287, 252); CaptureStep = 3; CaptureAt = Clock + 2; break;
	case 3:
		CaptureCheck(TEXT("the room opens"), Screen == EQuintScreen::Room && Party->InRoom());
		if (!bHost) { Next(1); break; }
		Save().Level = 3;
		FParse::Value(FCommandLine::Get(), TEXT("QuintLevel="), Save().Level);
		for (const TSharedPtr<FQuintSong>& Song : Library->Songs) if (!Wanted.IsEmpty() && Song->Title.Contains(Wanted)) { Select(Song); break; }
		Save().Part = 0;
		Go(EQuintScreen::Songs);
		PlaySelected();
		CaptureCheck(TEXT("the host's song is set"), Screen == EQuintScreen::Room && Party->Room.Song == Selected->Key());
		Party->Change([=](FQuintRoom& R) { R.Mode = EQuintMode(Mode); });
		Next(1);
		break;
	case 4:
		if (bHost && (Party->Members.Num() < Players || !Party->StartProblem().IsEmpty())) return;
		if (!bHost && !bWatcher && !Party->Status().bHasSong) return;
		if (bWatcher && !CanWatch()) return;
		if (!bHost && !bWatcher) CaptureClick(1687, 980);
		if (!bHost && !bWatcher) CaptureCheck(TEXT("READY works"), Party->Status().bReady);
		Next(1);
		break;
	case 5: Shot(TEXT("2_room")); Next(0.5); break;
	case 6: if (bHost || bWatcher) CaptureClick(1687, 980); Next(0); break;
	case 7:
		if (Screen != EQuintScreen::Playing) return;
		CaptureCheck(bWatcher ? TEXT("watching starts") : TEXT("the round starts"), bWatching == bWatcher && bOnlineRound);
		Voice->TakePeak();
		Next(0);
		break;
	case 8:
		if (SongTime() < 12) return;
		// In battle, wait for a gold section to be on the highway.
		if (Mode == 2 && SongTime() < 30 && !Run.Notes.ContainsByPredicate([this](const FQuintRun::FNote& N) { return Run.IsPowered(N) && N.Time > SongTime() + 0.4 && N.Time < SongTime() + 0.6; })) return;
		// The clocks agree when the song position matches the room's.
		CaptureCheck(FString::Printf(TEXT("in time with the room (%.0f ms off)"), (SongTime() + (bWatching ? 0.8 : 0) - Party->RoundTime()) * 1000),
			FMath::Abs(SongTime() + (bWatching ? 0.8 : 0) - Party->RoundTime()) < 0.06);
		if (!bHost) CaptureCheck(TEXT("the host's voice is heard"), Voice->TakePeak() > 0.05f);
		Shot(TEXT("3_play"));
		Next(0);
		break;
	case 9:
		// Wait for something worth seeing: an attack at work in battle.
		if (SongTime() < 20 || (Mode == 2 && SongTime() < 30 && !Run.Effects.ContainsByPredicate([=, this](const FQuintEffect& E) { return SongTime() > E.Start + 1.5 && SongTime() < E.End; }))) return;
		Shot(TEXT("4_play"));
		Next(0);
		if (!bHost || Mode != 2) break;
		// Every kind of trouble at once, to see how it looks.
		for (EQuintPower Power : { EQuintPower::BrokenString, EQuintPower::DoubleNotes }) Run.Suffer(Power, 1, SongTime());
		for (EQuintPower Power : { EQuintPower::PowerSteal, EQuintPower::Shield, EQuintPower::AmpOverload }) Run.Gain(Power, SongTime());
		CaptureStep = 22;
		CaptureAt = Clock + 0.12;
		for (int32 Index = 0; Index < 6 && FParse::Param(FCommandLine::Get(), TEXT("QuintCrowd")); ++Index)
		{
			static const TCHAR* const Names[] = { TEXT("d3vn"), TEXT("Nova"), TEXT("a_very_long_player_name"), TEXT("Kit"), TEXT("Moss"), TEXT("Echo") };
			FQuintStanding& Player = Party->Standings.AddDefaulted_GetRef();
			Player.Id = 10 + Index;
			Player.Name = FString::Chr(FQuintName::Stars[Index * 3].Mark) + FString(Index % 2 ? TEXT("") : TEXT("\x1CBC")) + Names[Index];
			Player.Part = RunPart;
			Player.Level = RunLevel;
			Player.Live.Score = 5000 * (Index + 1);
			Player.Live.Multiplier = uint8(1 + Index % 4);
			Player.Live.Streak = Index * 7;
			FRival& Rival = Rivals.AddDefaulted_GetRef();
			Rival.Id = Player.Id;
			Prepare(Rival.Run, Player.Id, Player.Part, Player.Level);
			Tell(TArray<FNews::FPart>{ { Player.Name, true }, { TEXT("  >  RUSH  >  YOU") } }, FLinearColor(1.f, 0.12f, 0.3f));
			CaptureAt = Clock + 2;
		}
		break;
	case 22: Shot(TEXT("4a_broken")); Run.Suffer(EQuintPower::AmpOverload, 1, SongTime()); Run.Suffer(EQuintPower::Blackout, 1, SongTime()); CaptureStep = 23; CaptureAt = Clock + 2; break;
	case 23:
		Shot(TEXT("4b_dark"));
		CaptureStep = 24;
		CaptureAt = Clock + 0.3;
		break;
	case 24:
		Party->Standings.RemoveAll([](const FQuintStanding& S) { return S.Id < 100; });
		Rivals.RemoveAll([](const FRival& R) { return R.Id < 100; });
		CaptureStep = 10;
		break;
	case 10:
		if (bWatcher)
		{
			if (bWatching) { CaptureWatched = WatchedId; return; }
			if (Screen != EQuintScreen::Results) return;
		}
		else
		{
			if (SongTime() < RoundEnd + (bHost ? 0 : 1.5)) return;
			UE_LOG(LogTemp, Display, TEXT("QUINT round: score %d, %d attacks taken, %d stored, %.2f ms per frame"), Run.Score,
				Run.Log.FilterByPredicate([](const FQuintInput& I) { return I.Kind == FQuintInput::EKind::Suffer; }).Num(), Run.Stored.Num(), FApp::GetDeltaTime() * 1000);
			for (const FRival& Rival : Rivals) CaptureCheck(FString::Printf(TEXT("a rival's highway follows their round (%d hits, %d mistakes shown)"), Rival.Run.Hits, Rival.Run.Misses + Rival.Run.BadInputs), Rival.Run.Hits > 20);
			Finish();
		}
		Next(4);
		break;
	case 11: if (bHost) Shot(TEXT("5_waiting")); Next(0); break;
	case 12: if (Party->Room.Phase != EQuintPhase::Lobby || (bWatcher && Screen != EQuintScreen::Results)) return; Next(4); break;
	case 13:
	{
		Shot(TEXT("6_results"));
		int32 Total = 0;
		for (const FQuintStanding& Player : Party->Ranking())
		{
			Total += Player.Live.Score;
			UE_LOG(LogTemp, Display, TEXT("QUINT standing: %d %s %d"), Player.Place, *Player.Name, Player.Live.Score);
			if (bWatcher && Player.Id == CaptureWatched) CaptureCheck(FString::Printf(TEXT("the watched round matches (%d, %d)"), Run.Score, Player.Live.Score), Run.Score == Player.Live.Score);
		}
		CaptureCheck(TEXT("everyone's score arrived"), Party->IsRoundOver() && Total == Party->TeamScore() && Party->Ranking().Num() == Players);
		Next(1);
		break;
	}
	case 14:
		Go(EQuintScreen::Room);
		// The host leaves first; somebody else must take over.
		if (bHost) Party->Leave();
		if (bHost) CaptureCheck(TEXT("leaving returns to the room list"), !Party->InRoom());
		Next(4);
		break;
	case 15:
		if (!bHost) CaptureCheck(TEXT("the room survives its host"), Party->InRoom() && Party->Link->Owner() != 0 && Party->Members.Num() >= 1);
		if (RoomRole == TEXT("join")) CaptureCheck(TEXT("the next player is host"), Party->IsHost());
		Next(1);
		break;
	default: CaptureStep = -1; ExitGame(); break;
	}
}
