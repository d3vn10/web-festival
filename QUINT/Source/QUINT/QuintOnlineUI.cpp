#include "QuintUI.h"

#include "QuintEffects.h"

using namespace QuintUi;

namespace
{
	const FLinearColor Rival(1.f, 0.12f, 0.3f);

	const FSlateBrush* SheetBrush()
	{
		static const FSlateRoundedBoxBrush Brush(FLinearColor(0.003f, 0.008f, 0.018f, 0.965f), 16.f, FLinearColor(0.04f, 0.42f, 0.58f), 2.f);
		return &Brush;
	}
	TSharedRef<SWidget> PanelBox(TSharedRef<SWidget> Inside)
	{
		return Panelled(FMargin(22, 18), Inside);
	}
	TSharedRef<SWidget> Wrapped(const FString& Value, int32 Size, FLinearColor Color, const ANSICHAR* Face = "Regular")
	{
		return SNew(STextBlock).Text(FText::FromString(Value)).Font(Font(Face, Size)).ColorAndOpacity(Color).AutoWrapText(true);
	}
	TSharedRef<SWidget> Clipped(const FString& Value, int32 Size, FLinearColor Color = Ink)
	{
		return SNew(STextBlock).Text(FText::FromString(Value)).Font(Font("Bold", Size)).ColorAndOpacity(Color).OverflowPolicy(ETextOverflowPolicy::Ellipsis);
	}
	TAttribute<FText> Live(TFunction<FString()> Get)
	{
		return TAttribute<FText>::CreateLambda([Get = MoveTemp(Get)] { return FText::FromString(Get()); });
	}
}

// ---------------------------------------------------------------- finding a room

TSharedRef<SWidget> SQuintRoot::FriendList(bool bInvite)
{
	AQuintGame* Q = Game.Get();
	TSharedRef<SScrollBox> Rows = SNew(SScrollBox);
	int32 Shown = 0;
	for (const FQuintFriend& Friend : Q->Friends)
	{
		const bool bHere = Q->Party->Find(Friend.Id) != nullptr;
		if (bHere) continue;
		++Shown;
		TSharedRef<SHorizontalBox> Row = SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)
			[
				SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()[Named(TEXT(""), Friend.Name, TEXT(""), 15)]
				+ SVerticalBox::Slot().AutoHeight()[Text(Friend.Room ? TEXT("In a QUINT room") : TEXT("Online"), 11, Friend.Room ? Mint : Soft, "Regular")]
			];
		if (Friend.Room)
		{
			Row->AddSlot().AutoWidth()[Button(Q->Art("btn_active"), FVector2D(118, 48), TEXT("JOIN"), [Q, Room = Friend.Room]
			{
				Q->Party->Link->Invitation = { Room, FString(), true };
			}, true)];
		}
		else if (bInvite)
		{
			Row->AddSlot().AutoWidth()[Button(Q->Art("btn_idle"), FVector2D(118, 48), TEXT("INVITE"), [this, Q, Friend]
			{
				Q->Party->Link->Invite(Friend.Id);
				Q->Message = FString::Printf(TEXT("Invited %s."), *Quint::PlainName(Friend.Name));
				Refresh();
			}, true)];
		}
		Rows->AddSlot().Padding(0, 3)[SNew(SBorder).BorderImage(RowBrush(0)).Padding(FMargin(14, 7, 8, 7))[Row]];
	}
	if (!Shown) Rows->AddSlot().Padding(0, 10)[Wrapped(TEXT("No other friends online."), 14, Soft)];
	return PanelBox(SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 10)[Text(bInvite ? TEXT("INVITE FRIENDS") : TEXT("FRIENDS"), 14, Cyan, "Bold", 200)]
		+ SVerticalBox::Slot().FillHeight(1)[Rows]);
}

TSharedRef<SWidget> SQuintRoot::OnlineHub()
{
	AQuintGame* Q = Game.Get();
	IQuintLink* Link = Q->Party->Link.Get();
	const FString Problem = Link->Problem();

	TSharedRef<SVerticalBox> New = SNew(SVerticalBox) + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 10)[Text(TEXT("NEW ROOM"), 14, Cyan, "Bold", 200)];
	for (uint8 Mode = 0; Mode < uint8(EQuintMode::Count); ++Mode)
	{
		New->AddSlot().AutoHeight().HAlign(HAlign_Left)[Choice(Quint::ModeNames[Mode], FVector2D(230, 74), [=, this] { return NewMode == Mode; }, [=, this] { NewMode = Mode; })];
		New->AddSlot().AutoHeight().Padding(6, 2, 0, 16)[Wrapped(Quint::ModeRules[Mode], 13, Soft)];
	}
	New->AddSlot().AutoHeight().Padding(0, 8, 0, 6)[Text(TEXT("WHO CAN JOIN AND WATCH"), 14, Cyan, "Bold", 200)];
	TSharedRef<SHorizontalBox> Opens = SNew(SHorizontalBox);
	for (uint8 Open = 0; Open < uint8(EQuintOpen::Count); ++Open)
	{
		Opens->AddSlot().AutoWidth()[Choice(Quint::OpenNames[Open], FVector2D(164, 58), [=, this] { return NewOpen == Open; }, [=, this] { NewOpen = Open; })];
	}
	New->AddSlot().AutoHeight()[Opens];
	New->AddSlot().FillHeight(1).VAlign(VAlign_Bottom)[SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight().Padding(4, 0, 0, 8)[Wrapped(Q->Message, 14, Pink, "Bold")]
		+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)
		[
			SNew(SQuintButton).Brush(Q->Art("btn_active")).Size(FVector2D(380, 128)).ShowLabel(true)
			.Label(FText::FromString(TEXT("CREATE ROOM")))
			.Usable_Lambda([=] { return Link->Problem().IsEmpty() && !Link->IsBusy(); })
			.Click([=, this]
			{
				Q->Message.Reset();
				Q->Party->Create(EQuintMode(NewMode), EQuintOpen(NewOpen));
			})
		]];

	TSharedRef<SScrollBox> Rooms = SNew(SScrollBox);
	for (const FQuintListing& Room : Link->Rooms)
	{
		auto Read = [&](const TCHAR* Name) { const FString* Value = Room.Tags.Find(Name); return Value ? *Value : FString(); };
		const int32 Mode = FMath::Clamp(FCString::Atoi(*Read(TEXT("mode"))), 0, int32(EQuintMode::Count) - 1);
		const bool bLive = Read(TEXT("live")) == TEXT("1");
		const FString Song = Read(TEXT("song"));
		Rooms->AddSlot().Padding(0, 4)
		[
			SNew(SBorder).BorderImage(RowBrush(0)).Padding(FMargin(18, 10, 10, 10))
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)
				[
					SNew(SVerticalBox)
					+ SVerticalBox::Slot().AutoHeight()[Named(TEXT(""), Read(TEXT("name")).Left(32), TEXT("'S ROOM"), 18)]
					+ SVerticalBox::Slot().AutoHeight()[Clipped(Song.IsEmpty() ? FString(TEXT("Choosing a song")) : Song, 13, Soft)]
				]
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(12, 0)
				[SNew(SBox).WidthOverride(150)[SNew(SVerticalBox)
					+ SVerticalBox::Slot().AutoHeight()[Text(Quint::ModeNames[Mode], 15, Cyan)]
					+ SVerticalBox::Slot().AutoHeight()[Text(bLive ? TEXT("PLAYING NOW") : TEXT("IN THE ROOM"), 11, bLive ? Gold : Soft)]]]
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(0, 0, 14, 0)[Text(FString::Printf(TEXT("%d / %d"), Room.Players, Room.Seats), 17)]
				+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_active"), FVector2D(170, 62), bLive ? TEXT("WATCH") : TEXT("JOIN"), [Q, Id = Room.Room]
				{
					Q->Message.Reset();
					Q->Party->Link->Join(Id);
				}, true)]
			]
		];
	}
	if (!Link->Rooms.Num()) Rooms->AddSlot().Padding(0, 10)[Wrapped(Problem.IsEmpty() ? TEXT("No open rooms right now. Create one and your friends can join it.") : *Problem, 16, Problem.IsEmpty() ? Soft : Pink)];

	return SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(44, 18)).Size(FVector2D(420, 126))[Stamp(Q, 0, FVector2D(420, 126), Q->Art("logo"), 2)]
		+ SCanvas::Slot().Position(FVector2D(500, 52)).Size(FVector2D(800, 60))[Text(TEXT("MULTIPLAYER"), 34, Ink, "Bold", 160)]
		+ SCanvas::Slot().Position(FVector2D(1498, 42)).Size(FVector2D(190, 81))[Button(Q->Art("btn_settings"), FVector2D(190, 81), TEXT("Settings"), [Q] { Q->OpenSettings(true); })]
		+ SCanvas::Slot().Position(FVector2D(1690, 42)).Size(FVector2D(190, 81))[Button(Q->Art("btn_back"), FVector2D(190, 81), TEXT("Back"), [Q] { Q->Go(EQuintScreen::Title); })]
		+ SCanvas::Slot().Position(FVector2D(44, 158)).Size(FVector2D(550, 882))[Enter(Q, 0, FVector2D(-140, 0), PanelBox(New))]
		+ SCanvas::Slot().Position(FVector2D(614, 158)).Size(FVector2D(790, 882))[PanelBox(SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 10)[Text(TEXT("OPEN ROOMS"), 14, Cyan, "Bold", 200)]
			+ SVerticalBox::Slot().FillHeight(1)[Rooms])]
		+ SCanvas::Slot().Position(FVector2D(1424, 158)).Size(FVector2D(456, 882))[Enter(Q, 0.16, FVector2D(140, 0), FriendList(false))];
}

// ---------------------------------------------------------------- the room

TSharedRef<SWidget> SQuintRoot::RoomScreen()
{
	AQuintGame* Q = Game.Get();
	FQuintParty* Party = Q->Party.Get();
	const FQuintRoom& Room = Party->Room;
	const bool bHost = Party->IsHost(), bLobby = Room.Phase == EQuintPhase::Lobby;
	const FQuintStatus Mine = Party->Status();

	// Players
	TSharedRef<SVerticalBox> People = SNew(SVerticalBox) + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 10)
		[Text(FString::Printf(TEXT("PLAYERS  %d / %d"), Party->Members.Num(), IQuintLink::Seats), 14, Cyan, "Bold", 200)];
	for (const FQuintMember& Member : Party->Members)
	{
		const uint64 Id = Member.Id;
		const bool bLeads = Id == Party->Link->Owner(), bMe = Id == Party->Me();
		const FQuintStanding* Player = bLobby ? nullptr : Party->Standings.FindByPredicate([=](const FQuintStanding& S) { return S.Id == Id; });
		const FQuintStatus& Status = Member.Status;
		const bool bMissing = !Room.Song.IsEmpty() && Member.bKnown && !Status.bHasSong;
		const FString Own = Room.Mode == EQuintMode::Coop ? FString::Printf(TEXT("%s, %s"), Quint::PartNames[Status.Part], Quint::LevelNames[Status.Level]) : FString();
		const FString State = Player && !Player->bLeft ? (Player->Live.bDone ? TEXT("FINISHED") : TEXT("PLAYING")) : bMissing ? TEXT("DOES NOT HAVE THIS SONG") : Status.bWatching ? TEXT("WATCHING")
			: bLeads ? TEXT("HOST") : Status.bReady ? TEXT("READY") : TEXT("NOT READY");
		TSharedRef<SHorizontalBox> Row = SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(0, 0, 12, 0)
			[SNew(SBox).WidthOverride(14).HeightOverride(34)[SNew(SImage).Image(FCoreStyle::Get().GetBrush("WhiteBrush"))
				.ColorAndOpacity_Lambda([=] { return FSlateColor(Party->IsSpeaking(Id) ? Mint : FLinearColor(0.03f, 0.08f, 0.12f)); })]]
			+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)
			[
				SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()[Named(TEXT(""), Member.Name, bMe ? TEXT("  (YOU)") : TEXT(""), 18)]
				+ SVerticalBox::Slot().AutoHeight()[Clipped(Own, 12, Soft)]
			]
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(8, 0)
			[Text(State, 13, bMissing ? Pink : Status.bReady || bLeads || Player ? Mint : Soft)];
		if (!bMe)
		{
			Row->AddSlot().AutoWidth()[Button(TAttribute<const FSlateBrush*>::CreateLambda([=] { const FQuintMember* M = Party->Find(Id); return Q->Art(M && M->bMuted ? "ico_mute" : "ico_volume"); }),
				FVector2D(46, 46), TEXT("Mute this player's voice"), [=] { if (FQuintMember* M = Party->Find(Id)) M->bMuted = !M->bMuted; })];
		}
		People->AddSlot().AutoHeight().Padding(0, 4)[SNew(SBorder).BorderImage(RowBrush(bMe ? 1 : 0)).Padding(FMargin(14, 9, 10, 9))[Row]];
	}
	const TCHAR* const VoiceHints[] = { TEXT("Voice chat is off. Turn it on in Settings."), TEXT("Hold %s to talk."), TEXT("Your microphone is on.") };
	const int32 VoiceMode = FMath::Clamp(Q->Save().VoiceMode, 0, 2);
	People->AddSlot().FillHeight(1).VAlign(VAlign_Bottom)[Text(FString(VoiceHints[VoiceMode]).Replace(TEXT("%s"), *Q->Save().TalkKey.GetDisplayName(false).ToString().ToUpper()), 13, Soft, "Regular")];

	// Song and rules
	if (Q->RoomSong()) { Q->Selected = Q->RoomSong(); ShowArt(); }
	else { Cover.Reset(); CoverKey.Reset(); CoverBrush = *Q->Art("ico_play"); }
	TSharedRef<SHorizontalBox> Modes = SNew(SHorizontalBox), Parts = SNew(SHorizontalBox), Levels = SNew(SHorizontalBox), Opens = SNew(SHorizontalBox);
	for (uint8 Mode = 0; Mode < uint8(EQuintMode::Count); ++Mode)
	{
		Modes->AddSlot().AutoWidth()[Choice(Quint::ModeNames[Mode], FVector2D(206, 68), [=] { return Party->Room.Mode == EQuintMode(Mode); },
			[=] { Party->Change([=](FQuintRoom& R) { R.Mode = EQuintMode(Mode); }); }, [=] { return bHost && bLobby; })];
	}
	for (uint8 Open = 0; Open < uint8(EQuintOpen::Count); ++Open)
	{
		Opens->AddSlot().AutoWidth()[Choice(Quint::OpenNames[Open], FVector2D(206, 58), [=] { return Party->Room.Open == EQuintOpen(Open); },
			[=] { Party->Change([=](FQuintRoom& R) { R.Open = EQuintOpen(Open); }); }, [=] { return bHost; })];
	}
	// Co-op players pick their own chart. In versus and battle everyone gets the host's.
	const bool bOwnChart = Room.Mode == EQuintMode::Coop;
	const TSharedPtr<FQuintSong> Song = Q->RoomSong();
	for (uint8 Index = 0; Index < 4; ++Index)
	{
		Parts->AddSlot().AutoWidth()[Choice(Quint::PartNames[Index], FVector2D(155, 58), [=] { return (bOwnChart ? Party->Status().Part : Party->Room.Part) == Index; }, [=]
		{
			Party->SetStatus([=](FQuintStatus& S)
			{
				S.Part = Index;
				for (int32 Try = 0; Try < Quint::NumLevels && !Song->NoteCounts[S.Part][S.Level]; ++Try) S.Level = (S.Level + 1) % Quint::NumLevels;
			});
		}, [=] { return bOwnChart && bLobby && Song && Song->HasPart(Index); })];
		Levels->AddSlot().AutoWidth()[Choice(Quint::LevelNames[Index], FVector2D(155, 58), [=] { return (bOwnChart ? Party->Status().Level : Party->Room.Level) == Index; },
			[=] { Party->SetStatus([=](FQuintStatus& S) { S.Level = Index; }); },
			[=] { return bOwnChart && bLobby && Song && Song->NoteCounts[Party->Status().Part][Index] > 0; })];
	}
	TSharedRef<SVerticalBox> Middle = SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight()
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth()[CoverArt(Q, &CoverBrush, 200, &CoverAt)]
			+ SHorizontalBox::Slot().FillWidth(1).Padding(22, 0, 0, 0)
			[
				SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()[Wrapped(Room.Song.IsEmpty() ? FString(TEXT("No song yet")) : Room.Title.Left(60), 24, Ink, "Bold")]
				+ SVerticalBox::Slot().AutoHeight().Padding(0, 4)[Clipped(Room.Artist, 16, Cyan)]
				+ SVerticalBox::Slot().AutoHeight()[Wrapped(!Room.Song.IsEmpty() && !Song ? TEXT("You do not have this song, or yours is a different version. Songs are not sent between players.") : TEXT(""), 13, Pink)]
				+ SVerticalBox::Slot().FillHeight(1).VAlign(VAlign_Bottom).HAlign(HAlign_Left)
				[bHost && bLobby ? Button(Q->Art("btn_active"), FVector2D(230, 80), TEXT("CHOOSE SONG"), [Q] { Q->Go(EQuintScreen::Songs); }, true) : SNullWidget::NullWidget]
			]
		]
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 20, 0, 4)[Text(TEXT("MODE"), 13, Soft, "Bold", 200)]
		+ SVerticalBox::Slot().AutoHeight()[Modes]
		+ SVerticalBox::Slot().AutoHeight().Padding(4, 4, 0, 0)[Wrapped(Quint::ModeRules[int32(Room.Mode)], 13, Soft)]
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 16, 0, 4)[Text(bOwnChart ? TEXT("YOUR PART") : TEXT("EVERYONE PLAYS"), 13, Soft, "Bold", 200)]
		+ SVerticalBox::Slot().AutoHeight()[Parts]
		+ SVerticalBox::Slot().AutoHeight()[Levels]
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 16, 0, 4)[Text(TEXT("WHO CAN JOIN AND WATCH"), 13, Soft, "Bold", 200)]
		+ SVerticalBox::Slot().AutoHeight()[Opens];

	// What this player can do now
	TSharedRef<SHorizontalBox> Actions = SNew(SHorizontalBox);
	auto Action = [&](const TCHAR* Label, double Width, bool bStrong, TFunction<void()> Click, TFunction<bool()> Usable)
	{
		Actions->AddSlot().AutoWidth().Padding(8, 0)[SNew(SQuintButton).Brush(Q->Art(bStrong ? "btn_active" : "btn_idle")).Size(FVector2D(Width, 116)).Label(FText::FromString(Label)).ShowLabel(true)
			.Usable(TAttribute<bool>::CreateLambda(Usable)).Click(Click)];
	};
	FString Hint = Q->Message;
	if (bLobby)
	{
		Action(Mine.bWatching ? TEXT("PLAY NEXT ROUND") : TEXT("JUST WATCH"), 330, false, [=] { Party->SetStatus([](FQuintStatus& S) { S.bWatching = !S.bWatching; S.bReady = false; }); }, [] { return true; });
		if (bHost) Action(TEXT("START"), 370, true, [=] { Q->Message.Reset(); Party->StartRound(); }, [=] { return Party->StartProblem().IsEmpty(); });
		else if (!Mine.bWatching) Action(Mine.bReady ? TEXT("NOT READY") : TEXT("READY"), 370, !Mine.bReady, [=] { Party->SetStatus([](FQuintStatus& S) { S.bReady = !S.bReady; }); }, [=] { return Party->Status().bHasSong; });
		if (Hint.IsEmpty()) Hint = bHost ? Party->StartProblem() : Mine.bWatching ? TEXT("You will watch the next round.") : Mine.bReady ? TEXT("Waiting for the host to start.") : TEXT("");
	}
	else
	{
		Action(TEXT("WATCH LIVE"), 400, true, [=] { Q->WatchRound(); }, [=] { return Q->CanWatch(); });
		if (Hint.IsEmpty()) Hint = TEXT("A round is being played. You can join the next one.");
	}

	return SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(44, 18)).Size(FVector2D(420, 126))[Stamp(Q, 0, FVector2D(420, 126), Q->Art("logo"), 2)]
		+ SCanvas::Slot().Position(FVector2D(500, 52)).Size(FVector2D(900, 60))[Named(TEXT(""), Party->NameOf(Party->Link->Owner()).ToUpper().Left(24), TEXT("'S ROOM"), 34)]
		+ SCanvas::Slot().Position(FVector2D(1498, 42)).Size(FVector2D(190, 81))[Button(Q->Art("btn_settings"), FVector2D(190, 81), TEXT("Settings"), [Q] { Q->OpenSettings(true); })]
		+ SCanvas::Slot().Position(FVector2D(1694, 46)).Size(FVector2D(186, 70))[Button(Q->Art("btn_idle"), FVector2D(186, 70), TEXT("LEAVE"), [=] { Q->Message.Reset(); Party->Leave(); }, true)]
		+ SCanvas::Slot().Position(FVector2D(44, 158)).Size(FVector2D(640, 740))[Enter(Q, 0, FVector2D(-140, 0), PanelBox(People))]
		+ SCanvas::Slot().Position(FVector2D(704, 158)).Size(FVector2D(700, 740))[Enter(Q, 0.08, FVector2D(0, 110), PanelBox(Middle))]
		+ SCanvas::Slot().Position(FVector2D(1424, 158)).Size(FVector2D(456, 740))[Enter(Q, 0.16, FVector2D(140, 0), FriendList(true))]
		+ SCanvas::Slot().Position(FVector2D(60, 936)).Size(FVector2D(860, 90))[SNew(SBox).VAlign(VAlign_Center)[Wrapped(Hint, 18, Q->Message.IsEmpty() ? Ink : Pink, "Bold")]]
		+ SCanvas::Slot().Position(FVector2D(960, 922)).Size(FVector2D(920, 120))[SNew(SBox).HAlign(HAlign_Right)[Actions]];
}

TSharedRef<SWidget> SQuintRoot::Invitation()
{
	AQuintGame* Q = Game.Get();
	const IQuintLink::FInvitation& Invite = Q->Party->Link->Invitation;
	if (!Invite.Room || Invite.bAccepted) return SNullWidget::NullWidget;
	return SNew(SBorder).BorderImage(SheetBrush()).Padding(FMargin(24, 16))
	[
		SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight()[Named(TEXT(""), Invite.From.Left(28), TEXT(" invited you to play"), 17)]
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 10, 0, 0)
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_active"), FVector2D(180, 64), TEXT("JOIN"), [Q] { Q->AnswerInvitation(true); }, true)]
			+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_idle"), FVector2D(180, 64), TEXT("NOT NOW"), [Q] { Q->AnswerInvitation(false); }, true)]
		]
	];
}

// ---------------------------------------------------------------- during and after a round

TSharedRef<SWidget> SQuintRoot::OnlineMenu()
{
	AQuintGame* Q = Game.Get();
	const FVector2D Wide(360, 122);
	return SNew(SOverlay) + SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)
	[
		SNew(SBorder).BorderImage(SheetBrush()).Padding(FMargin(70, 44))
		[
			SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[Text(Q->bWatching ? TEXT("WATCHING") : TEXT("STILL PLAYING"), 34, Ink, "Bold", 120)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 6, 0, 26)[Text(TEXT("A shared round cannot be paused."), 16, Soft, "Regular")]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[Button(Q->Art("btn_active"), Wide, TEXT("CONTINUE"), [Q] { Q->Resume(); }, true)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 8)[Button(Q->Art("btn_idle"), Wide, Q->bWatching ? TEXT("STOP WATCHING") : TEXT("LEAVE ROUND"), [Q] { Q->QuitRound(); }, true)]
		]
	];
}

TSharedRef<SWidget> SQuintRoot::OnlineResults()
{
	AQuintGame* Q = Game.Get();
	FQuintParty* Party = Q->Party.Get();
	const TArray<FQuintStanding> Order = Party->Ranking();
	const bool bOver = Party->IsRoundOver(), bTeam = Party->Room.Mode == EQuintMode::Coop;
	int32 Playing = 0, Winners = 0;
	bool bWon = false;
	for (const FQuintStanding& Player : Order)
	{
		Playing += !Player.Live.bDone && !Player.bLeft;
		if (Player.Place == 1 && !Player.bLeft) { ++Winners; bWon |= Player.Id == Party->Me(); }
	}
	FString Headline = !bOver ? FString::Printf(TEXT("WAITING FOR %d %s"), Playing, Playing == 1 ? TEXT("PLAYER") : TEXT("PLAYERS"))
		: bTeam ? FString(TEXT("TEAM SCORE")) : Winners > 1 ? FString(TEXT("DRAW")) : bWon ? FString(TEXT("YOU WIN")) : Winners ? FString(TEXT(" WINS")) : FString(TEXT("ROUND OVER"));
	const bool bOther = bOver && !bTeam && Winners == 1 && !bWon;

	auto Cell = [](TSharedRef<SHorizontalBox> Row, double Width, TSharedRef<SWidget> Inside, EHorizontalAlignment Align = HAlign_Right)
	{
		Row->AddSlot().AutoWidth().VAlign(VAlign_Center)[SNew(SBox).WidthOverride(Width).HAlign(Align)[Inside]];
	};
	TSharedRef<SHorizontalBox> Heads = SNew(SHorizontalBox);
	Cell(Heads, 570, Text(TEXT("PLAYER"), 12, Soft, "Bold", 150), HAlign_Left);
	Cell(Heads, 240, Text(TEXT("SCORE"), 12, Soft, "Bold", 150));
	Cell(Heads, 200, Text(TEXT("ACCURACY"), 12, Soft, "Bold", 150));
	Cell(Heads, 200, Text(TEXT("BEST STREAK"), 12, Soft, "Bold", 150));
	TSharedRef<SVerticalBox> Table = SNew(SVerticalBox) + SVerticalBox::Slot().AutoHeight().Padding(24, 0, 24, 6)[Heads];
	for (const FQuintStanding& Player : Order)
	{
		const uint64 Id = Player.Id;
		auto Show = [=](TFunction<FString(const FQuintLive&)> Get)
		{
			return Live([=] { const FQuintStanding* Now = Party->Standings.FindByPredicate([=](const FQuintStanding& S) { return S.Id == Id; }); return Now ? Get(Now->Live) : FString(); });
		};
		const FLinearColor Color = Player.bLeft ? Soft : !bTeam && bOver && Player.Place == 1 ? Gold : Ink;
		TSharedRef<SHorizontalBox> Row = SNew(SHorizontalBox);
		Cell(Row, 60, Text(bTeam || !bOver || Player.bLeft ? FString(TEXT("-")) : FString::FromInt(Player.Place), 26, Color), HAlign_Left);
		Cell(Row, 510, SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight()[Named(TEXT(""), Player.Name, Id == Party->Me() ? TEXT("  (YOU)") : TEXT(""), 21, Color)]
			+ SVerticalBox::Slot().AutoHeight()[Text(Player.bLeft ? FString(TEXT("LEFT THE ROUND")) : !Player.Live.bDone ? FString(TEXT("STILL PLAYING"))
				: FString::Printf(TEXT("%s, %s"), Quint::PartNames[Player.Part], Quint::LevelNames[Player.Level]), 12, Soft)], HAlign_Left);
		Cell(Row, 240, Text(Show([](const FQuintLive& L) { return FString::FormatAsNumber(L.Score); }), 27, Color));
		Cell(Row, 200, Text(Show([](const FQuintLive& L) { return FString::Printf(TEXT("%.1f%%"), L.Accuracy * 100); }), 20, Color));
		Cell(Row, 200, Text(Show([](const FQuintLive& L) { return FString::FormatAsNumber(L.BestStreak); }), 20, Color));
		Table->AddSlot().AutoHeight().Padding(0, 4)[SNew(SBorder).BorderImage(RowBrush(Id == Party->Me() ? 2 : 0)).Padding(FMargin(24, 7))[Row]];
	}
	TSharedRef<SVerticalBox> Top = SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[Text(Party->Room.Title.Left(60), 20, Soft)]
		+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[bOther ? Named(TEXT(""), Order[0].Name.ToUpper().Left(24), Headline, 46, Gold)
			: SNew(SQuintPaint).Size(FPainter::Measure(Headline, Font("Bold", 46, 60)) + FVector2D(40, 0)).Draw([=](FPainter& P, FVector2D Room)
			{
				P.Spin(Headline, Room / 2, Font("Bold", 46, 60), bOver && !bTeam ? Gold : Ink, 1 + (bOver ? 0.03 : 0.012) * Motion.Beat, bOver ? Motion.Wave(1.6) * 1.2 : 0);
			})];
	if (bTeam) Top->AddSlot().AutoHeight().HAlign(HAlign_Center)[Text(Live([=] { return FString::FormatAsNumber(Party->TeamScore()); }), 60, Cyan)];
	TSharedRef<SHorizontalBox> Actions = SNew(SHorizontalBox)
		+ SHorizontalBox::Slot().AutoWidth().Padding(8, 0)[Button(Q->Art("btn_active"), FVector2D(370, 122), TEXT("BACK TO ROOM"), [Q] { Q->Go(EQuintScreen::Room); }, true)];
	if (Q->CanWatch()) Actions->AddSlot().AutoWidth().Padding(8, 0)[Button(Q->Art("btn_idle"), FVector2D(370, 122), TEXT("WATCH THE REST"), [Q] { Q->WatchRound(); }, true)];
	const FString Best = Q->bWatching ? FString() : Q->BestLine();
	return SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(300, 870)).Size(FVector2D(1320, 40))[SNew(SBox).HAlign(HAlign_Center)[Text(Best, 18, Q->bNewBest ? Mint : Soft * 1.4f, "Bold", 60)]]
		+ SCanvas::Slot().Position(FVector2D(260, 36)).Size(FVector2D(1400, 230))[Top]
		+ SCanvas::Slot().Position(FVector2D(300, bTeam ? 262 : 180)).Size(FVector2D(1320, bTeam ? 600 : 680))[Enter(Q, 0.1, FVector2D(0, 80), PanelBox(Table))]
		+ SCanvas::Slot().Position(FVector2D(260, 922)).Size(FVector2D(1400, 130))[SNew(SBox).HAlign(HAlign_Center)[Actions]];
}

void QuintUi::PaintOnlineRound(FPainter& P, AQuintGame& Q)
{
	const FQuintParty& Party = *Q.Party;
	const EQuintMode Mode = Party.Room.Mode;
	const double Time = Q.SongTime();
	const uint64 Subject = Q.bWatching ? Q.WatchedId : Party.Me();
	static const FSlateRoundedBoxBrush Plate(FLinearColor(0.002f, 0.005f, 0.012f, 0.82f), 8.f, FLinearColor(0.03f, 0.30f, 0.42f, 0.7f), 1.5f);
	static const FSlateRoundedBoxBrush Own(FLinearColor(0.02f, 0.08f, 0.13f, 0.92f), 8.f, FLinearColor(0.05f, 0.75f, 1.f), 2.f);
	static const FSlateRoundedBoxBrush Aimed(FLinearColor(0.10f, 0.004f, 0.02f, 0.92f), 8.f, FLinearColor(1.f, 0.08f, 0.25f), 2.f);
	++P.Layer;

	// Everyone's score
	const double Left = 1590, Wide = 306;
	double Y = 112;
	if (Mode == EQuintMode::Coop)
	{
		P.Box(&Plate, FVector2D(Left, Y), FVector2D(Wide, 84));
		++P.Layer;
		P.Label(TEXT("TEAM SCORE"), FVector2D(Left + 16, Y + 8), Font("Bold", 12, 150), Cyan);
		P.Label(FString::FormatAsNumber(Party.TeamScore()), FVector2D(Left + Wide - 16, Y + 28), Font("Bold", 32), FLinearColor::White, 1);
		Y += 92;
	}
	const uint64 Target = Mode == EQuintMode::Battle && !Q.bWatching ? Party.Target() : 0;
	// This highway's own line; everyone else gets a highway of their own below it.
	for (const FQuintStanding& Player : Party.Ranking())
	{
		if (Player.Id != Subject) continue;
		P.Box(&Own, FVector2D(Left, Y), FVector2D(Wide, 52));
		++P.Layer;
		if (Party.IsSpeaking(Player.Id)) P.Fill(FVector2D(Left + 5, Y + 10), FVector2D(4, 32), Mint);
		P.Name(TEXT(""), Player.Name, TEXT(""), FVector2D(Left + 16, Y + 5), 13, Ink, 0, 14);
		P.Label(FString::Printf(TEXT("%s%.0f%%"), Mode == EQuintMode::Coop ? TEXT("") : *FString::Printf(TEXT("PLACE %d   "), Player.Place), Player.Live.Accuracy * 100), FVector2D(Left + 16, Y + 28), Font("Regular", 11), Soft * 1.4f);
		if (Q.Run.bShield) P.Label(TEXT("SHIELD"), FVector2D(Left + 118, Y + 29), Font("Bold", 10), Mint);
		P.Spin(FString::FormatAsNumber(FMath::RoundToInt32(Q.ShownScore)), FVector2D(Left + Wide - 66, Y + 26), Font("Bold", 20), FLinearColor::White, 1 + (Motion.bCalm ? 0 : 0.10 * FMath::Exp(-(Q.Clock - Q.ScoreAt) * 9)));
		Y += 62;
	}
	for (const FQuintMember& Member : Party.Members)
	{
		if (!Party.IsSpeaking(Member.Id) || Party.Room.Roster.Contains(Member.Id)) continue;
		P.Name(TEXT(""), Member.Name, TEXT(" is talking"), FVector2D(Left + Wide - 14, Y), 12, Mint, 1, 20);
		Y += 22;
	}
	PaintRivals(P, Q, FVector2D(1400, Y), FVector2D(Left + Wide, Mode == EQuintMode::Battle ? 690 : 830));

	if (Q.bWatching)
	{
		P.Name(TEXT("WATCHING  "), Party.NameOf(Subject).ToUpper(), TEXT(""), FVector2D(960, 80), 20, Gold, 0.5f);
		if (Party.Standings.Num() > 1) P.Label(TEXT("Left and Right change player"), FVector2D(960, 112), Font("Regular", 12), Soft, 0.5f);
	}
	if (Mode != EQuintMode::Battle) return;

	// What just happened
	for (int32 Index = 0; Index < Q.Feed.Num(); ++Index)
	{
		const AQuintGame::FNews& News = Q.Feed[Index];
		const float Fade = FMath::Clamp((5 - (Q.Clock - News.At)) / 0.6, 0.0, 1.0);
		if (Fade <= 0) continue;
		// New lines slide in from the edge.
		const FVector2D At(24 - (Motion.bCalm ? 0 : 260 * FMath::Exp(-(Q.Clock - News.At) * 11)), 112 + Index * 38);
		double Width = 28;
		for (const auto& Part : News.Parts) Width += FPainter::Measure(Part.bName ? FQuintName(Part.Text).Text.Left(16) : Part.Text, Part.bName ? NameFont(FQuintName(Part.Text), 13) : Font("Bold", 13)).X;
		P.Box(&Plate, At, FVector2D(Width, 34), FLinearColor(1, 1, 1, Fade));
		++P.Layer;
		double Along = At.X + 14;
		const FLinearColor Color = News.Color.CopyWithNewOpacity(Fade);
		for (const auto& Part : News.Parts)
		{
			if (Part.bName) Along += P.Name(TEXT(""), Part.Text, TEXT(""), FVector2D(Along, At.Y + 7), 13, Color, 0, 16);
			else { P.Label(Part.Text, FVector2D(Along, At.Y + 7), Font("Bold", 13), Color); Along += FPainter::Measure(Part.Text, Font("Bold", 13)).X; }
		}
	}

	// Abilities at work on this highway
	double X = 960;
	TArray<TPair<FString, bool>> Active;
	for (const FQuintEffect& Effect : Q.Run.Effects)
	{
		if (Time < Effect.Start || Time >= Effect.End) continue;
		const FQuintPowerInfo& Info = Quint::Powers[int32(Effect.Kind)];
		Active.Emplace(FString::Printf(TEXT("%s  %d"), Info.Name, FMath::CeilToInt32(Effect.End - Time)), Info.bSelf);
	}
	if (Q.Run.bShield) Active.Emplace(TEXT("SHIELD UP"), true);
	const FSlateFontInfo ChipFont = Font("Bold", 15);
	double Total = 0;
	for (const auto& Chip : Active) Total += FPainter::Measure(Chip.Key, ChipFont).X + 44;
	X -= Total / 2;
	for (const auto& Chip : Active)
	{
		const double Width = FPainter::Measure(Chip.Key, ChipFont).X + 34;
		P.Box(Chip.Value ? &Own : &Aimed, FVector2D(X, 142), FVector2D(Width, 40));
		++P.Layer;
		P.Label(Chip.Key, FVector2D(X + Width / 2, 149), ChipFont, Chip.Value ? Mint : Rival, 0.5f);
		X += Width + 10;
	}
	for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
	{
		const FQuintEffect* Broken = Q.Run.BrokenString(Pad, Time);
		if (!Broken) continue;
		const FVector2D At(960 + Quint::PadOffset(Q.RunLevel, Pad) * 259.2, 896);
		P.Box(&Aimed, At - FVector2D(78, 32), FVector2D(156, 64));
		++P.Layer;
		P.Label(TEXT("HAMMER IT"), At - FVector2D(0, 28), Font("Bold", 14, 40), Rival, 0.5f);
		P.Label(FString::FromInt(Quint::StringPresses - Broken->Presses), At - FVector2D(0, 7), Font("Bold", 20), FLinearColor::White, 0.5f);
	}

	// Stored abilities, as three small pads beside the console
	static const FSlateRoundedBoxBrush Empty(FLinearColor(0.004f, 0.007f, 0.013f, 0.85f), 14.f, FLinearColor(0.08f, 0.1f, 0.15f), 2.f);
	static const FSlateRoundedBoxBrush Filled(FLinearColor(0.10f, 0.045f, 0.004f, 0.95f), 14.f, FLinearColor(1.f, 0.48f, 0.05f), 3.f);
	for (int32 Slot = 0; Slot < Quint::PowerSlots; ++Slot)
	{
		const bool bFull = Q.Run.Stored.IsValidIndex(Slot), bNext = !Slot;
		const double Size = bNext ? 128 : 84;
		const FVector2D At(bNext ? 1590 : 1634 + Slot * 92, bNext ? 700 : 744);
		P.Box(bFull ? &Filled : &Empty, At, FVector2D(Size, Size), FLinearColor(1, 1, 1, bNext ? 1 : 0.8f));
		if (!bFull) continue;
		++P.Layer;
		FString First, Second;
		FString(Quint::Powers[int32(Q.Run.Stored[Slot])].Name).Split(TEXT(" "), &First, &Second);
		if (First.IsEmpty()) First = Quint::Powers[int32(Q.Run.Stored[Slot])].Name;
		const FSlateFontInfo Face = Font("Bold", bNext ? 14 : 9);
		const FVector2D Middle = At + FVector2D(Size / 2, Size / 2);
		P.Label(First, Middle - FVector2D(0, Second.IsEmpty() ? Size * 0.1 : Size * 0.2), Face, FLinearColor(1.f, 0.8f, 0.5f), 0.5f);
		P.Label(Second, Middle + FVector2D(0, Size * 0.02), Face, FLinearColor(1.f, 0.8f, 0.5f), 0.5f);
	}
	if (Q.Run.Stored.Num() && !Q.bWatching)
	{
		const FQuintPowerInfo& Info = Quint::Powers[int32(Q.Run.Stored[0])];
		const FString Key = Q.Save().PowerKey.GetDisplayName(false).ToString().ToUpper();
		if (Info.bSelf || !Target) P.Label(Key + (Info.bSelf ? TEXT(": USE") : TEXT(": NOBODY TO HIT")), FVector2D(1590, 836), Font("Bold", 12, 40), Gold);
		else P.Name(Key + TEXT(": HIT "), Party.NameOf(Target).ToUpper(), TEXT(""), FVector2D(1590, 836), 12, Gold, 0, 14);
		if (!Info.bSelf && Party.Standings.Num() > 2) P.Label(TEXT("TAB: CHANGE TARGET"), FVector2D(1590, 858), Font("Bold", 10, 40), Soft);
	}
}
