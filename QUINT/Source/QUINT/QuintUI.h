#pragma once

#include "UObject/StrongObjectPtr.h"
#include "Widgets/SCompoundWidget.h"
#include "Widgets/SLeafWidget.h"

class AQuintGame;
enum class EQuintScreen : uint8;
class SBox;
struct FQuintSong;
template <typename ItemType> class SListView;

/** The tablet clamped to the console: score, multiplier, streak and accuracy. */
class SQuintScoreScreen : public SLeafWidget
{
public:
	SLATE_BEGIN_ARGS(SQuintScoreScreen) {}
	SLATE_END_ARGS()
	void Construct(const FArguments&, AQuintGame* InGame);
	virtual FVector2D ComputeDesiredSize(float) const override { return FVector2D(1000, 584); }
	virtual int32 OnPaint(const FPaintArgs&, const FGeometry&, const FSlateRect&, FSlateWindowElementList&, int32, const FWidgetStyle&, bool) const override;

private:
	TWeakObjectPtr<AQuintGame> Game;
};

/** Everything drawn over the 3D view. One screen is built at a time in a 1920x1080 space. */
class SQuintRoot : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SQuintRoot) {}
	SLATE_END_ARGS()
	void Construct(const FArguments&, AQuintGame* InGame);

	/** Rebuilds for the game's current screen. */
	void Refresh();
	/** Covers the old screen, then shows the new one. Returns how long until it is in view. */
	double Change(EQuintScreen From, EQuintScreen To, bool bAtOnce);
	/** Swaps the screens once the old one is covered. Called every frame. */
	void Turn();
	void LibraryChanged();
	void MoveSelection(int32 By);

private:
	TSharedRef<SWidget> Title();
	TSharedRef<SWidget> SongSelect();
	TSharedRef<SWidget> Loading();
	TSharedRef<SWidget> Hud();
	TSharedRef<SWidget> PauseMenu();
	TSharedRef<SWidget> Results();
	TSharedRef<SWidget> Settings();

	// Playing together, in QuintOnlineUI.cpp
	TSharedRef<SWidget> OnlineHub();
	TSharedRef<SWidget> RoomScreen();
	TSharedRef<SWidget> OnlineMenu();
	TSharedRef<SWidget> OnlineResults();
	TSharedRef<SWidget> Invitation();
	TSharedRef<SWidget> FriendList(bool bInvite);
	uint8 NewMode = 0, NewOpen = 0; // for the next room

	TSharedRef<SWidget> Sprite(FName Name, FVector2D Size, TAttribute<FSlateColor> Tint = FSlateColor(FLinearColor::White));
	TSharedRef<SWidget> Button(TAttribute<const FSlateBrush*> Brush, FVector2D Size, const TCHAR* Label, TFunction<void()> Click, bool bShowLabel = false);
	TSharedRef<SWidget> Choice(const TCHAR* Label, FVector2D Size, TFunction<bool()> Active, TFunction<void()> Click, TFunction<bool()> Usable = nullptr);
	TSharedRef<SWidget> Backdrop(FName Image, float Dim, float Life = 1);
	TSharedRef<SWidget> KeySettings();
	void FilterSongs();
	void ShowArt();

	TWeakObjectPtr<AQuintGame> Game;
	TSharedPtr<SBox> Behind, Content;
	TSharedPtr<SListView<TSharedPtr<FQuintSong>>> List;
	TArray<TSharedPtr<FQuintSong>> Filtered;
	FString Search;
	TStrongObjectPtr<UTexture2D> Cover;
	FSlateBrush CoverBrush;
	FString CoverKey;
	double CoverAt = -10; // when the cover last changed
	double ChangeAt = -10;
	int32 ChangeStyle = 0;
	bool bChangeBack = false, bCovered = false;
	int32 SettingsPage = 0;
};
