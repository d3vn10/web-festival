#include "QuintUI.h"

#include "Engine/Texture2D.h"
#include "QuintEffects.h"
#include "Widgets/Input/SEditableTextBox.h"
#include "Widgets/Layout/SScaleBox.h"
#include "Widgets/Views/SListView.h"
#include "Widgets/Views/STableRow.h"

using namespace QuintUi;

namespace
{
	// ---- slider drawn with the supplied track and knob

	class SQuintSlider : public SLeafWidget
	{
	public:
		SLATE_BEGIN_ARGS(SQuintSlider) : _Min(0), _Max(1), _Step(0.01f) {}
			SLATE_ARGUMENT(AQuintGame*, Game)
			SLATE_ARGUMENT(float, Min)
			SLATE_ARGUMENT(float, Max)
			SLATE_ARGUMENT(float, Step)
			SLATE_ARGUMENT(TFunction<float()>, Get)
			SLATE_ARGUMENT(TFunction<void(float)>, Set)
			SLATE_ARGUMENT(TFunction<FString(float)>, Show)
		SLATE_END_ARGS()

		void Construct(const FArguments& Args)
		{
			Track = Args._Game->Art("slider_track");
			Knob = Args._Game->Art("slider_knob");
			Min = Args._Min;
			Max = Args._Max;
			Step = Args._Step;
			Get = Args._Get;
			Set = Args._Set;
			Show = Args._Show;
			SetCursor(EMouseCursor::Hand);
		}
		virtual FVector2D ComputeDesiredSize(float) const override { return FVector2D(560, 64); }
		virtual int32 OnPaint(const FPaintArgs&, const FGeometry& G, const FSlateRect&, FSlateWindowElementList& Out, int32 Layer, const FWidgetStyle&, bool) const override
		{
			const FVector2D Size = G.GetLocalSize();
			const float At = FMath::Clamp((Get() - Min) / (Max - Min), 0.f, 1.f), Left = Inset(Size.X), Right = Size.X - Left, X = FMath::Lerp(Left, Right, At);
			FPainter P{ G, Out, Layer };
			P.Box(Track, FVector2D::ZeroVector, Size);
			++P.Layer;
			TArray<FSlateGradientStop> Stops = { FSlateGradientStop(FVector2D(0, 0), Cyan), FSlateGradientStop(FVector2D(Right - Left, 0), Pink) };
			if (X > Left + 1) FSlateDrawElement::MakeGradient(Out, P.Layer, G.ToPaintGeometry(FVector2D(X - Left, 12), FSlateLayoutTransform(FVector2D(Left, Size.Y / 2 - 6))), Stops, Orient_Vertical);
			++P.Layer;
			P.Centered(Knob, FVector2D(X, Size.Y / 2), FVector2D(66, 66), IsHovered() ? FLinearColor(1.3f, 1.3f, 1.3f) : FLinearColor::White);
			return P.Layer;
		}
		virtual FReply OnMouseButtonDown(const FGeometry& G, const FPointerEvent& Event) override
		{
			if (Event.GetEffectingButton() != EKeys::LeftMouseButton) return FReply::Unhandled();
			Drag(G, Event);
			return FReply::Handled().CaptureMouse(AsShared());
		}
		virtual FReply OnMouseMove(const FGeometry& G, const FPointerEvent& Event) override
		{
			if (!HasMouseCapture()) return FReply::Unhandled();
			Drag(G, Event);
			return FReply::Handled();
		}
		virtual FReply OnMouseButtonUp(const FGeometry&, const FPointerEvent&) override
		{
			return HasMouseCapture() ? FReply::Handled().ReleaseMouseCapture() : FReply::Unhandled();
		}
		virtual FReply OnMouseWheel(const FGeometry&, const FPointerEvent& Event) override
		{
			Set(FMath::Clamp(Get() + Event.GetWheelDelta() * Step, Min, Max));
			return FReply::Handled();
		}

	private:
		static float Inset(float Width) { return Width * 0.062f; }
		void Drag(const FGeometry& G, const FPointerEvent& Event)
		{
			const float Width = G.GetLocalSize().X, Left = Inset(Width);
			const float At = FMath::Clamp((float(G.AbsoluteToLocal(Event.GetScreenSpacePosition()).X) - Left) / (Width - 2 * Left), 0.f, 1.f);
			Set(FMath::GridSnap(FMath::Lerp(Min, Max, At), Step));
		}
		const FSlateBrush* Track = nullptr;
		const FSlateBrush* Knob = nullptr;
		float Min = 0, Max = 1, Step = 0.01f;
		TFunction<float()> Get;
		TFunction<void(float)> Set;
		TFunction<FString(float)> Show;
	};

	// ---- numbers in the supplied digit art

	class SQuintDigits : public SLeafWidget
	{
	public:
		SLATE_BEGIN_ARGS(SQuintDigits) : _Height(120) {}
			SLATE_ARGUMENT(AQuintGame*, Game)
			SLATE_ARGUMENT(float, Height)
			SLATE_ARGUMENT(int32, Value)
		SLATE_END_ARGS()

		void Construct(const FArguments& Args)
		{
			Game = Args._Game;
			Height = Args._Height;
			Value = Args._Value;
		}
		virtual FVector2D ComputeDesiredSize(float) const override { return FVector2D(FString::FromInt(Value).Len() * Height * 0.80f + Height * 0.2f, Height); }
		virtual int32 OnPaint(const FPaintArgs&, const FGeometry& G, const FSlateRect&, FSlateWindowElementList& Out, int32 Layer, const FWidgetStyle&, bool) const override
		{
			if (!Game.IsValid()) return Layer;
			const double Roll = Game->Save().bReducedMotion ? 1 : FMath::InterpEaseOut(0.0, 1.0, FMath::Clamp((Game->Clock - Game->ShownAt - 0.3) / 1.1, 0.0, 1.0), 3);
			const FString Digits = FString::FromInt(FMath::RoundToInt32(Value * Roll));
			FPainter P{ G, Out, Layer };
			for (int32 Index = 0; Index < Digits.Len(); ++Index)
			{
				// Rolling digits hop; at rest they sway a little, one after the other.
				const double Hop = Roll < 1 ? FMath::Sin(Game->Clock * 36 + Index * 1.7) * 5 * (1 - Roll) : Motion.Wave(2.2, -Index * 0.6) * 2.5;
				P.Box(Game->Art(*FString::Printf(TEXT("digit_%c"), Digits[Index])), FVector2D(Index * Height * 0.80f, Hop), FVector2D(Height * 192 / 210, Height));
			}
			return Layer;
		}

	private:
		TWeakObjectPtr<AQuintGame> Game;
		float Height = 120;
		int32 Value = 0;
	};

	/** Streaks heat up as they grow. */
	FLinearColor StreakColor(int32 Streak)
	{
		if (Streak < 50) return FMath::Lerp(FLinearColor::White, FLinearColor(0.35f, 0.9f, 1.f), Streak / 50.f);
		if (Streak < 100) return FMath::Lerp(FLinearColor(0.35f, 0.9f, 1.f), FLinearColor(1.f, 0.62f, 0.12f), (Streak - 50) / 50.f);
		return FMath::Lerp(FLinearColor(1.f, 0.62f, 0.12f), FLinearColor(1.f, 0.22f, 0.45f), FMath::Min(1.f, (Streak - 100) / 100.f));
	}

	// ---- in-round feedback over the 3D view

	class SQuintHud : public SLeafWidget
	{
	public:
		SLATE_BEGIN_ARGS(SQuintHud) {}
		SLATE_END_ARGS()
		void Construct(const FArguments&, AQuintGame* InGame) { Game = InGame; }
		virtual FVector2D ComputeDesiredSize(float) const override { return FVector2D(1920, 1080); }

		virtual int32 OnPaint(const FPaintArgs&, const FGeometry& G, const FSlateRect&, FSlateWindowElementList& Out, int32 Layer, const FWidgetStyle&, bool) const override
		{
			if (!Game.IsValid() || !Game->Loaded) return Layer;
			AQuintGame& Q = *Game;
			FPainter P{ G, Out, Layer };
			const double Time = Q.SongTime();
			const bool bCalm = Q.Save().bReducedMotion;

			// Song line and progress
			const double Length = FMath::Max(1.0, Q.Run.Length), Done = FMath::Clamp(Time / Length, 0.0, 1.0);
			const FString Name = Q.Loaded->Song->Title + (Q.Loaded->Song->Artist.IsEmpty() ? TEXT("") : TEXT("  \x2022  ") + Q.Loaded->Song->Artist);
			static const FSlateRoundedBoxBrush Header(FLinearColor(0.002f, 0.005f, 0.012f, 0.82f), 12.f, FLinearColor(0.03f, 0.30f, 0.42f, 0.7f), 1.5f);
			P.Box(&Header, FVector2D(570, 8), FVector2D(780, 62));
			++P.Layer;
			P.Label(Name.Left(64), FVector2D(960, 16), Font("Bold", 15), Ink, 0.5f);
			P.Fill(FVector2D(660, 50), FVector2D(600, 5), FLinearColor(0.02f, 0.05f, 0.08f, 0.85f));
			for (const FQuintBreak& Break : Q.Run.Breaks) P.Fill(FVector2D(660 + 600 * Break.Start / Length, 50), FVector2D(600 * (Break.End - Break.Start) / Length, 5), FLinearColor(0.10f, 0.18f, 0.28f, 0.9f));
			++P.Layer;
			P.Fill(FVector2D(660, 50), FVector2D(600 * Done, 5), Cyan);
			P.Label(Clock(Time), FVector2D(645, 41), Font("Regular", 12), Soft, 1);
			P.Label(Clock(Length), FVector2D(1275, 41), Font("Regular", 12), Soft);
			if (Q.bRecorded && Q.OldBest)
			{
				const double New = Q.Clock - Q.BestAt;
				if (Q.BestAt > 0) P.Spin(FString::Printf(TEXT("NEW BEST  +%s"), *FString::FormatAsNumber(Q.Run.Score - Q.OldBest)), FVector2D(960, 86), Font("Bold", 14, 60), Mint, 1 + (bCalm ? 0 : 1.1 * FMath::Exp(-New * 4) + 0.04 * Motion.Beat));
				else P.Label(FString::Printf(TEXT("BEST  %s"), *FString::FormatAsNumber(Q.OldBest)), FVector2D(960, 76), Font("Bold", 12, 60), Soft * 1.4f, 0.5f);
			}
			if (Q.BestAt > 0 && Q.Clock - Q.BestAt < 2.2)
			{
				const double New = Q.Clock - Q.BestAt;
				P.Spin(TEXT("NEW HIGH SCORE"), FVector2D(960, 250), Font("Bold", 40, 160), FMath::Lerp(Mint, FLinearColor::White, 0.3f).CopyWithNewOpacity(float(FMath::Min(1.0, (2.2 - New) * 3))), bCalm ? 1 : FMath::Max(0.01, Spring(New / 0.6)));
			}

			// Every 50 notes in a row
			const double Mile = Q.Clock - Q.MilestoneAt;
			if (Mile < 1.5 && Q.ShownStreak >= 50)
			{
				const double In = bCalm ? 1 : FMath::Max(0.01, Spring(Mile / 0.6)), Wide = Q.ShownStreak >= 200 ? 66 : Q.ShownStreak >= 100 ? 54 : 44;
				const FLinearColor Tint = StreakColor(Q.ShownStreak).CopyWithNewOpacity(float(FMath::Min(1.0, (1.5 - Mile) * 4)));
				P.Spin(FString::FromInt(Q.ShownStreak / 50 * 50), FVector2D(300, 262), Font("Bold", int32(Wide * 1.5)), Tint, In, bCalm ? 0 : 7 * FMath::Sin(Mile * 30) * FMath::Exp(-Mile * 5));
				P.Spin(TEXT("NOTE STREAK"), FVector2D(300, 262 + Wide * 1.25), Font("Bold", 17, 160), Tint, In);
			}
			// The edges of the view burn with the music at the top multiplier.
			if (Q.ShownMultiplier >= 4 && !bCalm)
			{
				FMesh M(P);
				const FLinearColor Edge = Gold.CopyWithNewOpacity(0.10f + 0.16f * Motion.Beat), None = Gold.CopyWithNewOpacity(0);
				M.Quad(FVector2D(-600, 0), FVector2D(110, 0), FVector2D(110, 1080), FVector2D(-600, 1080), Edge, None, None, Edge);
				M.Quad(FVector2D(1810, 0), FVector2D(2520, 0), FVector2D(2520, 1080), FVector2D(1810, 1080), None, Edge, Edge, None);
				M.Draw();
				++P.Layer;
			}

			// Each pad shows its own judgment, just above it
			for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
			{
				const AQuintGame::FPadFeedback& F = Q.PadFeedback[Pad];
				const double Age = Q.Clock - F.At;
				if (Age >= 0.55) continue;
				static const TCHAR* const Looks[] = { TEXT("judge_perfect"), TEXT("judge_great"), TEXT("judge_good"), TEXT("judge_miss") };
				const FSlateBrush* Look = Q.Art(Looks[FMath::Min(int32(F.Event.Kind), 3)]);
				const double Pop = bCalm ? 1 : 1 + 0.25 * FMath::Exp(-Age * 24);
				const float Fade = FMath::Clamp((0.55 - Age) / 0.18, 0.0, 1.0);
				const FVector2D At(960 + Quint::PadOffset(Q.RunLevel, Pad) * 255, 806 - (bCalm ? 0 : 26 * Age));
				const double Height = 44;
				P.Layer++;
				P.Centered(Look, At, FVector2D(Height * Look->ImageSize.X / Look->ImageSize.Y, Height) * Pop, FLinearColor(1, 1, 1, Fade));
				const TCHAR* Note = F.Event.Kind == EQuintJudgment::HoldLost ? TEXT("LET GO") : F.Event.Kind == EQuintJudgment::BadInput ? TEXT("NO NOTE")
					: F.Event.Kind == EQuintJudgment::Great || F.Event.Kind == EQuintJudgment::Good ? (F.Event.Offset < 0 ? TEXT("EARLY") : TEXT("LATE")) : nullptr;
				if (Note) P.Label(Note, At - FVector2D(0, 45), Font("Bold", 12, 100), FLinearColor(Ink.R, Ink.G, Ink.B, Fade), 0.5f);
			}
			const double Rise = Q.Clock - Q.MultiplierAt;
			if (Rise < 1.3 && Q.ShownMultiplier > 1)
			{
				const float Fade = FMath::Clamp((1.3 - Rise) / 0.35, 0.0, 1.0);
				const double Pop = bCalm ? 1 : 1 + 0.5 * FMath::Exp(-Rise * 12);
				P.Centered(Q.Art(*FString::Printf(TEXT("mult_%d"), Q.ShownMultiplier)), Q.bOnlineRound ? FVector2D(1300, 320) : FVector2D(1600, 590), FVector2D(150, 116) * Pop, FLinearColor(1, 1, 1, Fade));
			}

			// Count-in
			if (Time < 0.55 && Time > -3.0)
			{
				const bool bGo = Time >= 0;
				const int32 Count = FMath::CeilToInt32(-Time);
				const double Into = bGo ? Time : 1 - (-Time - (Count - 1));
				const double Pop = bCalm ? 1 : 1 + 0.6 * FMath::Exp(-Into * 11);
				const float Fade = bGo ? FMath::Clamp((0.55 - Time) / 0.2, 0.0, 1.0) : FMath::Clamp((1 - Into) / 0.15, 0.0, 1.0);
				const FSlateBrush* Art = Q.Art(bGo ? FName("count_go") : FName(*FString::Printf(TEXT("count_%d"), FMath::Clamp(Count, 1, 3))));
				P.Centered(Art, FVector2D(960, 440), (bGo ? FVector2D(611, 299) : FVector2D(290, 320)) * Pop, FLinearColor(1, 1, 1, Fade));
			}

			// Long gaps announce when the notes return
			if (const FQuintBreak* Break = Q.Run.ActiveBreak(Time))
			{
				const double Until = (Break->bOutro ? Break->End : Break->AppearAt) - Time;
				if (Time > Break->Start + 0.7 && Until > -0.5 && Time > 0.7)
				{
					const FString Heading = Break->bOutro ? TEXT("STAGE CLEAR") : Until <= 0 ? TEXT("GET READY") : Break->bIntro ? TEXT("INTRO") : TEXT("BREAK");
					const FString Detail = Break->bOutro ? TEXT("Enjoy the outro") : Until <= 0 ? TEXT("Notes incoming") : FString::Printf(TEXT("Notes in %d"), FMath::CeilToInt32(Until));
					P.Label(Heading, FVector2D(960, 392), Font("Bold", 34, 160), Until <= 0 ? Mint : Cyan, 0.5f);
					P.Label(Detail, FVector2D(960, 452), Font("Bold", 20), Ink, 0.5f);
				}
			}
			if (Q.bOnlineRound) PaintOnlineRound(P, Q);
			if (Q.Save().bMuted || Q.Save().Volume <= 0) P.Label(TEXT("MUTED"), FVector2D(588, 16), Font("Bold", 12, 100), Pink);
			return P.Layer;
		}
		// The pads can be clicked or tapped.
		virtual FReply OnMouseButtonDown(const FGeometry& G, const FPointerEvent& Event) override
		{
			const FVector2D At = G.AbsoluteToLocal(Event.GetScreenSpacePosition());
			if (!Game.IsValid() || At.Y < 830 || At.Y > 1000 || At.X < 312 || At.X > 1608) return FReply::Unhandled();
			Clicked = FMath::Clamp(int32((At.X - 312) / 259.2), 0, Quint::NumPads - 1);
			Game->PadDown(Clicked);
			return FReply::Handled().CaptureMouse(AsShared());
		}
		virtual FReply OnMouseButtonDoubleClick(const FGeometry& G, const FPointerEvent& Event) override { return OnMouseButtonDown(G, Event); }
		virtual FReply OnMouseButtonUp(const FGeometry&, const FPointerEvent&) override
		{
			if (Clicked == INDEX_NONE) return FReply::Unhandled();
			if (Game.IsValid()) Game->PadUp(Clicked);
			Clicked = INDEX_NONE;
			return FReply::Handled().ReleaseMouseCapture();
		}

	private:
		TWeakObjectPtr<AQuintGame> Game;
		int32 Clicked = INDEX_NONE;
	};
}

// ---------------------------------------------------------------- score tablet

void SQuintScoreScreen::Construct(const FArguments&, AQuintGame* InGame)
{
	Game = InGame;
}

int32 SQuintScoreScreen::OnPaint(const FPaintArgs&, const FGeometry& G, const FSlateRect&, FSlateWindowElementList& Out, int32 Layer, const FWidgetStyle&, bool) const
{
	if (!Game.IsValid()) return Layer;
	const AQuintGame& Q = *Game;
	const bool bRound = Q.Loaded.IsValid();
	const FQuintRun& Run = Q.Run;
	const int32 Multiplier = bRound ? Run.Multiplier() : 1;

	FPainter P{ G, Out, Layer };
	static const FSlateRoundedBoxBrush Pill(FLinearColor(0.01f, 0.05f, 0.08f, 1.f), 10.f, FLinearColor(0.04f, 0.4f, 0.55f), 2.f);
	static const FSlateRoundedBoxBrush Box(FLinearColor(0.02f, 0.18f, 0.24f, 1.f), 14.f, FLinearColor(0.05f, 0.6f, 0.75f), 2.f);
	static const FSlateRoundedBoxBrush Hot(FLinearColor(0.12f, 0.04f, 0.005f, 1.f), 14.f, FLinearColor(1.f, 0.42f, 0.03f), 7.f);
	const FString Song = bRound ? Q.Loaded->Song->Title.ToUpper().Left(22) : FString(TEXT("QUINT"));
	const FSlateFontInfo Small = Font("Bold", 20);
	const double Wide = FPainter::Measure(Song, Small).X + 40;
	P.Box(&Pill, FVector2D(960 - Wide, 26), FVector2D(Wide, 50));
	P.Fill(FVector2D(40, 268), FVector2D(920, 2), FLinearColor(0.03f, 0.22f, 0.3f));
	P.Box(Multiplier >= 4 ? &Hot : &Box, FVector2D(40, 298), FVector2D(470, 112));
	P.Fill(FVector2D(40, 540), FVector2D(920, 5), FLinearColor(0.02f, 0.10f, 0.14f));
	++P.Layer;
	P.Label(Song, FVector2D(960 - Wide / 2, 34), Small, Ink, 0.5f);
	P.Label(TEXT("SCORE:"), FVector2D(44, 44), Font("Bold", 30), Ink);
	// Numbers kick with every note: the score leans on its left edge, the streak shakes and grows.
	const double Hit = Motion.bCalm ? 0 : FMath::Exp(-(Q.Clock - Q.ScoreAt) * 9), Kick = Motion.bCalm ? 0 : FMath::Exp(-(Q.Clock - Q.StreakAt) * 8);
	const FSlateFontInfo Big = Font("Bold", 104);
	const FString Points = FString::FormatAsNumber(bRound ? FMath::RoundToInt32(Q.ShownScore) : 0);
	const FVector2D Room = FPainter::Measure(Points, Big);
	P.Spin(Points, FVector2D(40 + Room.X * (0.5 + 0.025 * Hit), 92 + Room.Y / 2), Big, FMath::Lerp(FLinearColor::White, FLinearColor(0.45f, 0.95f, 1.f), float(Hit)), 1 + 0.05 * Hit);
	const FLinearColor Accent = Multiplier >= 4 ? Gold : Ink;
	P.Label(TEXT("MULTIPLIER:"), FVector2D(66, 332), Font("Bold", 31), Accent);
	const double Up = Motion.bCalm ? 0 : FMath::Exp(-(Q.Clock - Q.MultiplierAt) * 3.5);
	P.Spin(FString::Printf(TEXT("%dx"), Multiplier), FVector2D(436, 354), Font("Bold", 58), Multiplier >= 4 ? FLinearColor(1.f, 0.75f, 0.35f) : FLinearColor::White,
		1 + 0.7 * Up + (Multiplier >= 4 ? 0.07 * Motion.Beat : 0), 14 * Up * FMath::Sin((Q.Clock - Q.MultiplierAt) * 24));
	const int32 Streak = bRound ? Run.Streak : 0;
	const double Lost = Q.Clock - Q.StreakLostAt, Grown = AQuintGame::StreakSize(Streak);
	// The word makes way as the number grows.
	const float Away = float(FMath::Clamp((Grown - 1) * 2, 0.0, 1.0));
	P.Label(TEXT("STREAK:"), FVector2D(FMath::Lerp(560.f, 540.f, Away), FMath::Lerp(332.f, 280.f, Away)), Font("Bold", Away > 0.5f ? 19 : 31), Ink);
	const FSlateFontInfo Face = Font("Bold", 100);
	const FString Count = FString::FormatAsNumber(Streak);
	const double Size = 0.5 * Grown * (1 + 0.20 * Kick);
	P.Spin(Count, FVector2D(946 - FPainter::Measure(Count, Face).X * 0.25 * Grown, 356), Face, FMath::Lerp(StreakColor(Streak), FLinearColor::White, float(Kick) * 0.6f), Size, Kick * 9 * FMath::Sin((Q.Clock - Q.StreakAt) * 42));
	if (bRound && Lost < 0.7 && !Motion.bCalm) P.Spin(FString::FormatAsNumber(Q.LostStreak), FVector2D(840, 356 + 150 * Lost * Lost), Face, FLinearColor(1.f, 0.05f, 0.12f, float(1 - Lost / 0.7)), 0.5 * AQuintGame::StreakSize(Q.LostStreak), Lost * 40);
	P.Label(TEXT("ACCURACY:"), FVector2D(44, 456), Font("Bold", 31), Ink);
	P.Label(FString::Printf(TEXT("%.2f%%"), (bRound ? Run.LiveAccuracy() : 1) * 100), FVector2D(330, 432), Font("Bold", 56), FLinearColor::White);
	const double Done = bRound ? FMath::Clamp(Q.SongTime() / FMath::Max(1.0, Run.Length), 0.0, 1.0) : 0;
	P.Fill(FVector2D(40, 540), FVector2D(920 * Done, 5), Cyan);

	// Ring filling towards the next multiplier
	const float Fill = !bRound ? 0 : Multiplier >= 4 ? 1.f : (Run.Streak % 10) / 10.f;
	TArray<FVector2D> Track, Arc;
	for (int32 Index = 0; Index <= 40; ++Index)
	{
		const double Angle = -UE_DOUBLE_HALF_PI + UE_DOUBLE_TWO_PI * Index / 40;
		const FVector2D Point = FVector2D(890, 476) + FVector2D(FMath::Cos(Angle), FMath::Sin(Angle)) * 38;
		Track.Add(Point);
		if (Index <= Fill * 40) Arc.Add(Point);
	}
	FSlateDrawElement::MakeLines(Out, P.Layer, G.ToPaintGeometry(), Track, ESlateDrawEffect::None, FLinearColor(0.02f, 0.12f, 0.17f), true, 8);
	if (Arc.Num() > 1) FSlateDrawElement::MakeLines(Out, P.Layer + 1, G.ToPaintGeometry(), Arc, ESlateDrawEffect::None, Multiplier >= 4 ? Gold : FLinearColor(0.35f, 0.15f, 1.f), true, 8);
	return P.Layer + 1;
}

// ---------------------------------------------------------------- root

void SQuintRoot::Construct(const FArguments&, AQuintGame* InGame)
{
	Game = InGame;
	SetVisibility(EVisibility::SelfHitTestInvisible);
	ChildSlot
	[
		SNew(SOverlay)
		+ SOverlay::Slot()[SAssignNew(Behind, SBox).Visibility(EVisibility::SelfHitTestInvisible)]
		+ SOverlay::Slot()
		[
			// The results wait behind the finale until it fades.
			SNew(SScaleBox).Stretch(EStretch::ScaleToFit).Visibility_Lambda([InGame] { return InGame->InFinale() && InGame->Clock < InGame->ShownAt ? EVisibility::Hidden : EVisibility::SelfHitTestInvisible; })
			[SAssignNew(Content, SBox).WidthOverride(1920).HeightOverride(1080).Visibility(EVisibility::SelfHitTestInvisible)]
		]
		+ SOverlay::Slot()
		[
			// The finale plays over the results, and any click ends it.
			SNew(SBorder).BorderImage(FStyleDefaults::GetNoBrush()).Padding(0)
			.Visibility_Lambda([InGame] { return InGame->InFinale() ? EVisibility::Visible : EVisibility::Collapsed; })
			.OnMouseButtonDown_Lambda([InGame](const FGeometry&, const FPointerEvent&) { InGame->SkipFinale(); return FReply::Handled(); })
			[SNew(SScaleBox).Stretch(EStretch::ScaleToFit)[SNew(SQuintPaint).Size(FVector2D(1920, 1080)).Draw([InGame](FPainter& P, FVector2D) { PaintFinale(P, *InGame); })]]
		]
		+ SOverlay::Slot()
		[
			SNew(SQuintPaint).Draw([this, InGame](FPainter& P, FVector2D Size) { PaintWipe(P, Size, *InGame, ChangeStyle, bChangeBack, InGame->Clock - ChangeAt); })
		]
	];
}

TSharedRef<SWidget> SQuintRoot::Sprite(FName Name, FVector2D Size, TAttribute<FSlateColor> Tint)
{
	return SNew(SBox).WidthOverride(Size.X).HeightOverride(Size.Y)[SNew(SImage).Image(Game->Art(Name)).ColorAndOpacity(Tint)];
}

TSharedRef<SWidget> SQuintRoot::Button(TAttribute<const FSlateBrush*> Brush, FVector2D Size, const TCHAR* Label, TFunction<void()> Click, bool bShowLabel)
{
	return SNew(SQuintButton).Brush(Brush).Size(Size).Label(FText::FromString(Label)).ShowLabel(bShowLabel).Click(Click);
}

TSharedRef<SWidget> SQuintRoot::Choice(const TCHAR* Label, FVector2D Size, TFunction<bool()> Active, TFunction<void()> Click, TFunction<bool()> Usable)
{
	const FSlateBrush* On = Game->Art("btn_active");
	const FSlateBrush* Off = Game->Art("btn_idle");
	return SNew(SQuintButton).Brush_Lambda([=] { return Active() ? On : Off; }).Size(Size).Label(FText::FromString(Label)).ShowLabel(true)
		.Usable_Lambda([=] { return !Usable || Usable(); }).Click(Click);
}

TSharedRef<SWidget> SQuintRoot::Backdrop(FName Image, float Dim, float Life)
{
	return SNew(SQuintPaint).Draw([Q = Game.Get(), Brush = Game->Art(Image), Dim, Life](FPainter& P, FVector2D Size) { PaintBackdrop(P, Size, *Q, Brush, Dim, Life); });
}

double SQuintRoot::Change(EQuintScreen From, EQuintScreen To, bool bAtOnce)
{
	if (bAtOnce || Motion.bCalm)
	{
		bCovered = true;
		Refresh();
		return 0;
	}
	auto Depth = [](EQuintScreen Screen) { return Screen == EQuintScreen::Title ? 0 : Screen == EQuintScreen::Online ? 1 : Screen == EQuintScreen::Room ? 2 : Screen == EQuintScreen::Songs ? 3 : 4; };
	ChangeStyle = To == EQuintScreen::Playing ? 1 : To == EQuintScreen::Results ? 2 : 0;
	bChangeBack = Depth(To) < Depth(From);
	// A second change while the first is still covering simply ends up at the newer screen.
	if (bCovered || Game->Clock - ChangeAt > CoverTime) ChangeAt = Game->Clock;
	bCovered = false;
	return FMath::Max(0.0, ChangeAt + CoverTime - Game->Clock);
}

void SQuintRoot::Turn()
{
	if (const float Scale = Content->GetTickSpaceGeometry().Scale; Scale > 0.1f) Motion.Scale = Scale;
	if (bCovered || Game->Clock - ChangeAt < CoverTime) return;
	bCovered = true;
	Refresh();
}

void SQuintRoot::Refresh()
{
	if (!Game.IsValid() || !bCovered) return; // the next screen is on its way
	List.Reset();
	TSharedRef<SWidget> Back = SNullWidget::NullWidget, Front = SNullWidget::NullWidget;
	switch (Game->Screen)
	{
	case EQuintScreen::Title: Back = Backdrop("bg_title", 0); Front = Title(); break;
	case EQuintScreen::Songs: Back = Backdrop("bg_arena", 0.35f, 0.8f); Front = SongSelect(); break;
	case EQuintScreen::Loading: Back = Backdrop("bg_arena", 0.45f); Front = Loading(); break;
	case EQuintScreen::Playing: Front = Hud(); break;
	case EQuintScreen::Paused: Back = SNew(SImage).ColorAndOpacity(FLinearColor(0, 0.002f, 0.008f, 0.55f)).Image(FCoreStyle::Get().GetBrush("WhiteBrush")); Front = Game->bOnlineRound ? OnlineMenu() : PauseMenu(); break;
	case EQuintScreen::Results: Back = Backdrop("bg_arena", 0.42f, 0.5f); Front = Game->bOnlineRound ? OnlineResults() : Results(); break;
	case EQuintScreen::Online: Back = Backdrop("bg_arena", 0.45f); Front = OnlineHub(); break;
	case EQuintScreen::Room: Back = Backdrop("bg_arena", 0.45f); Front = RoomScreen(); break;
	}
	if (Game->bSettings) Front = Settings();
	Behind->SetContent(Back);
	Content->SetContent(SNew(SOverlay) + SOverlay::Slot()[Front] + SOverlay::Slot().HAlign(HAlign_Right).VAlign(VAlign_Top).Padding(0, 110, 24, 0)[Invitation()]);
}

// ---------------------------------------------------------------- title and loading

TSharedRef<SWidget> SQuintRoot::Title()
{
	AQuintGame* Q = Game.Get();
	auto At = [](double X, FVector2D Size) { return FVector2D(X, 965) - Size / 2; };
	const FVector2D Mark(1200, 922), Play(408, 172), Online(400, 143), Small(260, 111), Exit(260, 84);
	return SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(360, 0)).Size(Mark)[SNew(SQuintPaint).Size(Mark).Draw([Q, Look = TSharedPtr<TStrongObjectPtr<UMaterialInstanceDynamic>>(new TStrongObjectPtr<UMaterialInstanceDynamic>(
				UMaterialInstanceDynamic::Create(LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Materials/M_UiLogo.M_UiLogo")), GetTransientPackage()))), Brush = MakeShared<FSlateBrush>()](FPainter& P, FVector2D Size)
			{
				UMaterialInstanceDynamic* Lights = Look->Get();
				Brush->SetResourceObject(Lights);
				Brush->DrawAs = ESlateBrushDrawType::Image;
				Lights->SetTextureParameterValue("Tex", Cast<UTexture2D>(Q->Art("logo_title")->GetResourceObject()));
				Lights->SetScalarParameterValue("Phase", Motion.bCalm ? 0 : float(FMath::Fmod(Motion.Clock * 0.7, 1000.0)));
				Lights->SetScalarParameterValue("Glow", Motion.bCalm ? 0 : 1);
				Lights->SetScalarParameterValue("Beat", Motion.Beat);
				Lights->SetScalarParameterValue("Sheen", Motion.bCalm ? -1 : float(FMath::Fmod(Motion.Clock, 4.2) / 1.5 * 1.5 - 0.25));
				const double T = Q->Clock - Q->ShownAt - 0.1;
				if (T <= 0) return;
				const double In = Motion.bCalm ? 1 : Spring(T / 0.9);
				P.Spin(&Brush.Get(), Size / 2 + FVector2D(0, Motion.Wave(0.9) * 7), Size, FLinearColor(1, 1, 1, float(FMath::Min(1.0, T * 4))), FMath::Lerp(1.35, 1.0, In) * (1 + 0.010 * Motion.Beat + 0.006 * Motion.Wave(0.7)), Motion.Wave(0.6) * 0.5);
			})]
		+ SCanvas::Slot().Position(At(385, Small)).Size(Small)[Enter(Q, 0.35, FVector2D(0, 190), Button(Q->Art("btn_settings"), Small, TEXT("Settings"), [Q] { Q->OpenSettings(true); }))]
		+ SCanvas::Slot().Position(At(742, Play)).Size(Play)[Enter(Q, 0.45, FVector2D(0, 190), Button(Q->Art("btn_play"), Play, TEXT("Play"), [Q] { Q->Go(EQuintScreen::Songs); }))]
		+ SCanvas::Slot().Position(At(1164, Online)).Size(Online)[Enter(Q, 0.55, FVector2D(0, 190), Button(Q->Art("btn_active"), Online, TEXT("MULTIPLAYER"), [Q] { Q->Go(EQuintScreen::Online); }, true))]
		+ SCanvas::Slot().Position(At(1535, Exit)).Size(Exit)[Enter(Q, 0.65, FVector2D(0, 190), Button(Q->Art("btn_idle"), Exit, TEXT("EXIT"), [Q] { Q->ExitGame(); }, true))];
}

TSharedRef<SWidget> SQuintRoot::Loading()
{
	AQuintGame* Q = Game.Get();
	const TSharedPtr<FQuintSong> Song = Q->Selected;
	ShowArt();
	return SNew(SOverlay)
		+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)
		[
			SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[CoverArt(Q, &CoverBrush, 380, &CoverAt)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 36, 0, 0)[Text(Song->Title, 38)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 6)[Text(Song->Artist, 22, Soft)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 26)
			[Text(FString::Printf(TEXT("%s   /   %s"), Quint::PartNames[Q->RunPart], Quint::LevelNames[Q->RunLevel]), 18, Cyan, "Bold", 120)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[Text(TAttribute<FText>::CreateLambda([Q] { return FText::FromString(Q->Loaded ? TEXT("WAITING FOR THE OTHERS") : TEXT("SETTING THE STAGE")); }), 14, Pink, "Bold", 300)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 22, 0, 0)[SNew(SQuintPaint).Size(FVector2D(400, 46)).Draw([](FPainter& P, FVector2D Size)
			{
				// A wave of pads while the song is read
				FMesh M(P);
				for (int32 Index = 0; Index < 15; ++Index)
				{
					const double High = Size.Y * (0.18 + 0.82 * FMath::Pow(0.5 + 0.5 * FMath::Sin(Motion.Clock * 5 - Index * 0.55), 2.0)), X = Index * Size.X / 15, Y = (Size.Y - High) / 2;
					const FLinearColor Color = FMath::Lerp(Cyan, Pink, Index / 14.f);
					M.Quad(FVector2D(X, Y), FVector2D(X + 16, Y), FVector2D(X + 16, Y + High), FVector2D(X, Y + High), Color);
				}
				M.Draw();
			})]
		];
}

// ---------------------------------------------------------------- song select

void SQuintRoot::FilterSongs()
{
	Filtered.Reset();
	const UQuintSave& S = Game->Save();
	TArray<FString> Words;
	Search.ParseIntoArrayWS(Words);
	for (const TSharedPtr<FQuintSong>& Song : Game->Library->Songs)
	{
		const FString Haystack = Song->Title + TEXT(" ") + Song->Artist + TEXT(" ") + Song->Album + TEXT(" ") + Song->Genre + TEXT(" ") + FString::FromInt(Song->Year);
		bool bMatch = true;
		for (const FString& Word : Words) bMatch &= Haystack.Contains(Word);
		if (bMatch) Filtered.Add(Song);
	}
	const int32 Sort = S.Sort, Part = S.Part, Level = S.Level;
	Filtered.Sort([&](const TSharedPtr<FQuintSong>& A, const TSharedPtr<FQuintSong>& B)
	{
		if (Sort == 3)
		{
			const bool L = S.Favourites.Contains(A->Key()), R = S.Favourites.Contains(B->Key());
			if (L != R) return L;
		}
		if (Sort == 2 && A->Stars(Part, Level) != B->Stars(Part, Level)) return A->Stars(Part, Level) < B->Stars(Part, Level);
		if (Sort == 1)
		{
			const int32 Order = A->Artist.Compare(B->Artist, ESearchCase::IgnoreCase);
			if (Order) return Order < 0;
		}
		return A->Title.Compare(B->Title, ESearchCase::IgnoreCase) < 0;
	});
	if (List) List->RequestListRefresh();
}

void SQuintRoot::LibraryChanged()
{
	if (Game->bSettings) { Refresh(); return; }
	if (Game->Screen != EQuintScreen::Songs) return;
	FilterSongs();
	if (Game->Selected && List) { List->SetSelection(Game->Selected, ESelectInfo::Direct); List->RequestScrollIntoView(Game->Selected); }
	ShowArt();
}

void SQuintRoot::MoveSelection(int32 By)
{
	if (!Filtered.Num() || !List) return;
	const int32 At = Filtered.Find(Game->Selected);
	const TSharedPtr<FQuintSong> Next = Filtered[At == INDEX_NONE ? 0 : FMath::Clamp(At + By, 0, Filtered.Num() - 1)];
	List->SetSelection(Next, ESelectInfo::OnNavigation);
	List->RequestScrollIntoView(Next);
}

void SQuintRoot::ShowArt()
{
	const TSharedPtr<FQuintSong> Song = Game->Selected;
	if (!Song || CoverKey == Song->Key()) return;
	CoverKey = Song->Key();
	auto Use = [this](UTexture2D* Texture)
	{
		// The game's own mark stands in for songs without a cover.
		Cover.Reset(Texture);
		CoverAt = Game->Clock;
		if (!Texture) { CoverBrush = *Game->Art("ico_play"); return; }
		CoverBrush = FSlateBrush();
		CoverBrush.SetResourceObject(Texture);
		CoverBrush.ImageSize = FVector2D(Texture->GetSizeX(), Texture->GetSizeY());
		CoverBrush.DrawAs = ESlateBrushDrawType::Image;
	};
	Use(nullptr);
	Game->Library->LoadArt(Song, [Weak = TWeakPtr<SWidget>(AsShared()), this, Use, Key = CoverKey](UTexture2D* Texture)
	{
		if (Weak.IsValid() && CoverKey == Key) Use(Texture);
	});
}

TSharedRef<SWidget> SQuintRoot::SongSelect()
{
	AQuintGame* Q = Game.Get();
	UQuintSave* S = &Q->Save();
	FilterSongs();
	ShowArt();

	auto Row = [this, Q, S](TSharedPtr<FQuintSong> Song, const TSharedRef<STableViewBase>& Owner) -> TSharedRef<ITableRow>
	{
		static const FTableRowStyle Bare = FTableRowStyle(FCoreStyle::Get().GetWidgetStyle<FTableRowStyle>("TableView.Row"))
			.SetEvenRowBackgroundBrush(FSlateNoResource()).SetOddRowBackgroundBrush(FSlateNoResource())
			.SetEvenRowBackgroundHoveredBrush(FSlateNoResource()).SetOddRowBackgroundHoveredBrush(FSlateNoResource())
			.SetActiveBrush(FSlateNoResource()).SetActiveHoveredBrush(FSlateNoResource()).SetInactiveBrush(FSlateNoResource())
			.SetInactiveHoveredBrush(FSlateNoResource()).SetSelectorFocusedBrush(FSlateNoResource());
		TSharedRef<SHorizontalBox> Stars = SNew(SHorizontalBox);
		for (int32 Index = 0; Index < 5; ++Index)
		{
			Stars->AddSlot().AutoWidth().Padding(-3, 0)
			[SNew(SBox).WidthOverride(34).HeightOverride(33)[SNew(SImage).Image_Lambda([=] { return Q->Art(Song->Stars(S->Part, S->Level) > Index ? "star_on" : "star_off"); })]];
		}
		TSharedRef<STableRow<TSharedPtr<FQuintSong>>> Line = SNew(STableRow<TSharedPtr<FQuintSong>>, Owner).Style(&Bare).Padding(FMargin(0, 3, 8, 3));
		TWeakPtr<STableRow<TSharedPtr<FQuintSong>>> Weak = Line;
		Line->SetContent(
			SNew(SBorder).Padding(FMargin(22, 9, 16, 9)).BorderImage_Lambda([=]
			{
				const auto Pinned = Weak.Pin();
				return RowBrush(Song == Q->Selected ? 2 : Pinned && Pinned->IsHovered() ? 1 : 0);
			})
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)
				[SNew(SBox).Padding(FMargin(0, 0, 16, 0)).Visibility_Lambda([=] { return Song == Q->Selected ? EVisibility::HitTestInvisible : EVisibility::Collapsed; })[Bars(Q, FVector2D(34, 36), 4)]]
				+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)
				[
					SNew(SVerticalBox)
					+ SVerticalBox::Slot().AutoHeight()[SNew(STextBlock).Text(FText::FromString(Song->Title)).Font(Font("Bold", 18)).ColorAndOpacity(Ink).OverflowPolicy(ETextOverflowPolicy::Ellipsis)]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 2, 0, 0)[SNew(STextBlock).Text(FText::FromString(Song->Artist)).Font(Font("Regular", 13)).ColorAndOpacity(Soft).OverflowPolicy(ETextOverflowPolicy::Ellipsis)]
				]
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(14, 0)[Stars]
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)
				[
					SNew(SBox).WidthOverride(50).HeightOverride(54)
					[SNew(SImage).Image_Lambda([=]() -> const FSlateBrush*
					{
						const FQuintScore* Best = S->Best(UQuintLibrary::ScoreKey(*Song, S->Part, S->Level));
						return Best ? Q->Art(*(TEXT("rank_") + Best->Rank.ToLower().Replace(TEXT("+"), TEXT("plus")))) : FStyleDefaults::GetNoBrush();
					})]
				]
				+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(12, 0, 0, 0)
				[SNew(SQuintButton).Size(FVector2D(44, 40)).Brush(Q->Art("heart")).Label(FText::FromString(TEXT("Favourite"))).Click([=]
				{
					if (!S->Favourites.Remove(Song->Key())) S->Favourites.Add(Song->Key());
				}).Tint_Lambda([=] { return S->Favourites.Contains(Song->Key()) ? FLinearColor::White : FLinearColor(0.25f, 0.3f, 0.4f, 0.4f); })]
			]);
		return Line;
	};

	static const FEditableTextBoxStyle Field = []
	{
		FEditableTextBoxStyle Style = FCoreStyle::Get().GetWidgetStyle<FEditableTextBoxStyle>("NormalEditableTextBox");
		const FSlateRoundedBoxBrush Rest(FLinearColor(0.004f, 0.012f, 0.026f, 0.92f), 8.f, FLinearColor(0.03f, 0.30f, 0.42f), 1.5f);
		const FSlateRoundedBoxBrush Live(FLinearColor(0.006f, 0.018f, 0.036f, 0.96f), 8.f, FLinearColor(0.05f, 0.75f, 1.f), 2.f);
		Style.SetBackgroundImageNormal(Rest).SetBackgroundImageHovered(Live).SetBackgroundImageFocused(Live).SetBackgroundColor(FLinearColor::White);
		Style.SetForegroundColor(Ink).SetFocusedForegroundColor(Ink);
		return Style;
	}();
	static const TCHAR* const SortNames[] = { TEXT("TITLE"), TEXT("ARTIST"), TEXT("DIFFICULTY"), TEXT("FAVOURITES") };

	SAssignNew(List, SListView<TSharedPtr<FQuintSong>>).ListItemsSource(&Filtered).SelectionMode(ESelectionMode::Single)
		.OnGenerateRow_Lambda(Row)
		.OnSelectionChanged_Lambda([this, Q](TSharedPtr<FQuintSong> Song, ESelectInfo::Type)
		{
			if (!Song) return;
			Q->Select(Song);
			ShowArt();
		})
		.OnMouseButtonDoubleClick_Lambda([Q](TSharedPtr<FQuintSong>) { Q->PlaySelected(); });
	if (Q->Selected)
	{
		List->SetSelection(Q->Selected, ESelectInfo::Direct);
		List->RequestScrollIntoView(Q->Selected);
	}

	auto Detail = [Q](TFunction<FString(const FQuintSong&)> Get) { return TAttribute<FText>::CreateLambda([=] { return FText::FromString(Q->Selected ? Get(*Q->Selected) : FString()); }); };
	TSharedRef<SHorizontalBox> Parts = SNew(SHorizontalBox), Levels = SNew(SHorizontalBox);
	for (int32 Index = 0; Index < 4; ++Index)
	{
		Parts->AddSlot().AutoWidth().Padding(1, 0)[Choice(Quint::PartNames[Index], FVector2D(161, 60), [=] { return S->Part == Index; },
			[=] { Q->SetPart(Index); }, [=] { return Q->Selected && Q->Selected->HasPart(Index); })];
		Levels->AddSlot().AutoWidth().Padding(1, 0)[Choice(Quint::LevelNames[Index], FVector2D(161, 60), [=] { return S->Level == Index; },
			[=] { Q->SetLevel(Index); }, [=] { return Q->Selected && Q->Selected->NoteCounts[S->Part][Index] > 0; })];
	}
	TSharedRef<SHorizontalBox> BigStars = SNew(SHorizontalBox);
	for (int32 Index = 0; Index < 5; ++Index)
	{
		BigStars->AddSlot().AutoWidth()[SNew(SBox).WidthOverride(54).HeightOverride(52)
			[SNew(SImage).Image_Lambda([=] { return Q->Art(Q->Selected && Q->Selected->Stars(S->Part, S->Level) > Index ? "star_on" : "star_off"); })]];
	}
	const FVector2D Icon(74, 74);

	return SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(44, 18)).Size(FVector2D(420, 126))[Stamp(Q, 0, FVector2D(420, 126), Q->Art("logo"), 2)]
		+ SCanvas::Slot().Position(FVector2D(500, 44)).Size(FVector2D(660, 74))
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth()[Sprite("ico_search", Icon)]
			+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center).Padding(8, 0, 0, 0)
			[SNew(SBox).HeightOverride(62)[SNew(SEditableTextBox).Style(&Field).Font(Font("Regular", 18)).Padding(FMargin(18, 14))
				.HintText(FText::FromString(TEXT("Search title, artist, album, genre or year"))).Text(FText::FromString(Search))
				.OnTextChanged_Lambda([this](const FText& Value) { Search = Value.ToString(); FilterSongs(); })]]
		]
		+ SCanvas::Slot().Position(FVector2D(1190, 44)).Size(FVector2D(690, 78))
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth().Padding(3, 0)[Button(Q->Art("ico_sort"), Icon, TEXT("Change sort order"), [this, S] { S->Sort = (S->Sort + 1) % 4; FilterSongs(); })]
			+ SHorizontalBox::Slot().AutoWidth().Padding(3, 0)[Button(Q->Art("ico_shuffle"), Icon, TEXT("Pick a random song"), [this, Q]
			{
				if (!Filtered.Num()) return;
				const TSharedPtr<FQuintSong> Song = Filtered[FMath::RandHelper(Filtered.Num())];
				List->SetSelection(Song, ESelectInfo::OnNavigation);
				List->RequestScrollIntoView(Song);
			})]
			+ SHorizontalBox::Slot().AutoWidth().Padding(3, 0)[Button(Q->Art("ico_folder"), Icon, TEXT("Add a music folder"), [Q] { Q->Library->AddFolder(); })]
			+ SHorizontalBox::Slot().AutoWidth().Padding(3, 0)[Button(TAttribute<const FSlateBrush*>::CreateLambda([=] { return Q->Art(S->bMuted ? "ico_mute" : "ico_volume"); }), Icon, TEXT("Mute"),
				[=] { S->bMuted = !S->bMuted; Q->ApplySettings(false); })]
			+ SHorizontalBox::Slot().FillWidth(1).HAlign(HAlign_Right)[Button(Q->Art("btn_settings"), FVector2D(182, 78), TEXT("Settings"), [Q] { Q->OpenSettings(true); })]
			+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_back"), FVector2D(182, 78), TEXT("Back"), [Q] { Q->LeaveSongs(); })]
		]
		+ SCanvas::Slot().Position(FVector2D(48, 158)).Size(FVector2D(1112, 30))
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().FillWidth(1)[Text(TAttribute<FText>::CreateLambda([this, Q]
			{
				const UQuintLibrary& L = *Q->Library;
				return FText::FromString(L.IsScanning() ? FString::Printf(TEXT("READING PACKAGES  %d / %d"), L.ScanDone(), L.ScanTotal())
					: FString::Printf(TEXT("%d SONGS"), Filtered.Num()));
			}), 13, Cyan, "Bold", 120)]
			+ SHorizontalBox::Slot().AutoWidth()[Text(TAttribute<FText>::CreateLambda([S] { return FText::FromString(FString(TEXT("SORTED BY ")) + SortNames[S->Sort]); }), 13, Soft, "Bold", 120)]
		]
		+ SCanvas::Slot().Position(FVector2D(44, 190)).Size(FVector2D(1120, 850))
		[
			Enter(Q, 0, FVector2D(-140, 0), SNew(SOverlay)
			+ SOverlay::Slot()[Panelled(FMargin(12), List.ToSharedRef())]
			+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)
			[
				SNew(STextBlock).Font(Font("Bold", 20)).ColorAndOpacity(Soft).Justification(ETextJustify::Center)
				.Visibility_Lambda([this, Q] { return Filtered.Num() || Q->Library->IsScanning() ? EVisibility::Collapsed : EVisibility::HitTestInvisible; })
				.Text_Lambda([Q] { return FText::FromString(Q->Library->Songs.Num() ? TEXT("No songs match your search.")
					: TEXT("No songs yet.\nUse the folder button to add a folder of .con or rb3con packages.")); })
			])
		]
		+ SCanvas::Slot().Position(FVector2D(1190, 158)).Size(FVector2D(690, 882))
		[
			SNew(SBox).Visibility_Lambda([Q] { return Q->Selected ? EVisibility::SelfHitTestInvisible : EVisibility::Hidden; })
			[Enter(Q, 0.08, FVector2D(140, 0), Panelled(FMargin(20, 22, 16, 14),
				SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().AutoWidth()[CoverArt(Q, &CoverBrush, 270, &CoverAt)]
					+ SHorizontalBox::Slot().FillWidth(1).Padding(22, 0, 0, 0)
					[
						SNew(SVerticalBox)
						+ SVerticalBox::Slot().AutoHeight()[SNew(STextBlock).Text(Detail([](const FQuintSong& Song) { return Song.Title; })).Font(Font("Bold", 25)).ColorAndOpacity(Ink).AutoWrapText(true)]
						+ SVerticalBox::Slot().AutoHeight().Padding(0, 6)[SNew(STextBlock).Text(Detail([](const FQuintSong& Song) { return Song.Artist; })).Font(Font("Bold", 17)).ColorAndOpacity(Cyan).AutoWrapText(true)]
						+ SVerticalBox::Slot().AutoHeight()[SNew(STextBlock).Text(Detail([](const FQuintSong& Song) { return Song.Album; })).Font(Font("Regular", 14)).ColorAndOpacity(Soft).AutoWrapText(true)]
						+ SVerticalBox::Slot().AutoHeight().Padding(0, 10, 0, 0)[Text(Detail([](const FQuintSong& Song)
						{
							return (Song.Year ? FString::Printf(TEXT("%d   "), Song.Year) : FString()) + FString::Printf(TEXT("%s   %.0f BPM"), *Clock(Song.Length), Song.Bpm);
						}), 14, Soft)]
					]
				]
				+ SVerticalBox::Slot().AutoHeight().Padding(4, 18, 0, 2)[Text(TEXT("PART"), 12, Soft, "Bold", 200)]
				+ SVerticalBox::Slot().AutoHeight()[Parts]
				+ SVerticalBox::Slot().AutoHeight().Padding(4, 12, 0, 2)[Text(TEXT("DIFFICULTY"), 12, Soft, "Bold", 200)]
				+ SVerticalBox::Slot().AutoHeight()[Levels]
				+ SVerticalBox::Slot().AutoHeight().Padding(0, 14, 0, 0)
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().AutoWidth()[BigStars]
					+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center).HAlign(HAlign_Right).Padding(0, 0, 8, 0)
					[Text(Detail([S](const FQuintSong& Song) { return FString::FormatAsNumber(Song.NoteCounts[S->Part][S->Level]) + TEXT(" NOTES"); }), 15, Soft)]
				]
				+ SVerticalBox::Slot().AutoHeight().Padding(6, 10, 0, 0)[Text(Detail([S](const FQuintSong& Song)
				{
					const FQuintScore* Best = S->Best(UQuintLibrary::ScoreKey(Song, S->Part, S->Level));
					return Best ? FString::Printf(TEXT("BEST  %s   %.1f%%   %s"), *FString::FormatAsNumber(Best->Score), Best->Accuracy * 100,
						Best->bAllPerfect ? TEXT("ALL PERFECT") : Best->bFullCombo ? TEXT("FULL COMBO") : *FString::Printf(TEXT("%d STREAK"), Best->BestStreak)) : FString(TEXT("NOT PLAYED YET"));
				}), 15, Mint)]
				+ SVerticalBox::Slot().AutoHeight().Padding(6, 3, 0, 0)[Text(Detail([S](const FQuintSong& Song)
				{
					const FQuintRecord* Record = S->Records.Find(UQuintLibrary::ScoreKey(Song, S->Part, S->Level));
					FString Line;
					for (int32 Index = 1; Record && Index < FMath::Min(3, Record->Top.Num()); ++Index) Line += FString::Printf(TEXT("%s  %s     "), Index == 1 ? TEXT("2ND") : TEXT("3RD"), *FString::FormatAsNumber(Record->Top[Index].Score));
					return Record ? Line + FString::Printf(TEXT("PLAYED %d"), Record->Plays) : Line;
				}), 12, Soft)]
				+ SVerticalBox::Slot().AutoHeight().Padding(6, 8, 0, 0)[SNew(STextBlock).Font(Font("Bold", 14)).ColorAndOpacity(Pink).AutoWrapText(true)
					.Text_Lambda([Q] { return FText::FromString(Q->Message); })]
				+ SVerticalBox::Slot().FillHeight(1).VAlign(VAlign_Bottom)
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)
					[Button(TAttribute<const FSlateBrush*>::CreateLambda([Q] { return Q->Art(Q->IsPreviewing() ? "ico_pause" : "ico_play"); }), FVector2D(100, 100), TEXT("Preview"), [Q] { Q->TogglePreview(); })]
					+ SHorizontalBox::Slot().FillWidth(1).HAlign(HAlign_Center)
					[Q->Party->InRoom() ? Button(Q->Art("btn_active"), FVector2D(420, 150), TEXT("USE THIS SONG"), [Q] { Q->PlaySelected(); }, true)
						: Button(Q->Art("btn_play"), FVector2D(430, 181), TEXT("Play"), [Q] { Q->PlaySelected(); })]
				]))
			]
		];
}

// ---------------------------------------------------------------- round

TSharedRef<SWidget> SQuintRoot::Hud()
{
	AQuintGame* Q = Game.Get();
	return SNew(SOverlay)
		+ SOverlay::Slot()[SNew(SQuintHud, Q)]
		+ SOverlay::Slot().HAlign(HAlign_Right).VAlign(VAlign_Top).Padding(24)
		[Button(Q->Art("ico_pause"), FVector2D(72, 72), Q->bOnlineRound ? TEXT("Menu") : TEXT("Pause"), [Q] { Q->Pause(); })];
}

TSharedRef<SWidget> SQuintRoot::PauseMenu()
{
	AQuintGame* Q = Game.Get();
	constexpr double Scale = 1.62;
	const FVector2D Size(444 * Scale, 516 * Scale), Corner((1920 - Size.X) / 2, (1080 - Size.Y) / 2);
	static const FSlateRoundedBoxBrush Light(FLinearColor(1, 1, 1, 0.10f), 22.f, FLinearColor(1, 1, 1, 0.75f), 3.f);
	TSharedRef<SCanvas> Canvas = SNew(SCanvas) + SCanvas::Slot().Position(Corner).Size(Size)[Sprite("panel_pause", Size)];
	// The buttons are part of the panel art; these sit exactly over them.
	const TCHAR* const Names[] = { TEXT("Resume"), TEXT("Restart"), TEXT("Quit") };
	for (int32 Index = 0; Index < 3; ++Index)
	{
		const FVector2D Area(301 * Scale, 85 * Scale);
		Canvas->AddSlot().Position(Corner + FVector2D(72, 147 + 105.5 * Index) * Scale).Size(Area)
		[
			SNew(SQuintButton).Size(Area).Label(FText::FromString(Names[Index]))
			.Brush_Lambda([=]() -> const FSlateBrush* { return Q->PauseChoice == Index ? &Light : FStyleDefaults::GetNoBrush(); })
			.Click([=] { Index == 0 ? Q->Resume() : Index == 1 ? Q->Restart() : Q->QuitRound(); })
		];
	}
	Canvas->AddSlot().Position(FVector2D(1920 - 340, 36)).Size(FVector2D(300, 128))[Button(Q->Art("btn_settings"), FVector2D(300, 128), TEXT("Settings"), [Q] { Q->OpenSettings(true); })];
	Canvas->AddSlot().Position(Corner).Size(Size)[SNew(SQuintPaint).Size(Size).Draw([Q, Scale](FPainter& P, FVector2D)
	{
		P.Runner(FVector2D(72, 147 + 105.5 * Q->PauseChoice) * Scale, FVector2D(301, 85) * Scale, 22, Motion.bCalm ? 0.2 : Motion.Clock * 0.35, Cyan, Pink, 5);
	})];
	return Enter(Q, 0, FVector2D(0, 60), Canvas);
}

TSharedRef<SWidget> SQuintRoot::Results()
{
	AQuintGame* Q = Game.Get();
	const FQuintRun& Run = Q->Run;
	const FQuintSong& Song = *Q->Loaded->Song;
	const FString Rank = FString(Run.Rank()).ToLower().Replace(TEXT("+"), TEXT("plus"));
	auto Number = [Q](double Delay, int32 Size, FLinearColor Color, double Value, TFunction<FString(double)> Show)
	{
		return Counting(Q, Delay, Size, Color, [=](double Done) { return Show(Value * Done); });
	};
	auto Whole = [](double Value) { return FString::FormatAsNumber(FMath::RoundToInt32(Value)); };
	auto Stat = [](const TCHAR* Name, TSharedRef<SWidget> Value)
	{
		return SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight()[Text(Name, 13, Soft, "Bold", 140)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Left)[Value];
	};
	double Delay = 0.9;
	auto Count = [&, this](FName Art, FVector2D Size, int32 Value)
	{
		Delay += 0.12;
		return Enter(Q, Delay, FVector2D(60, 0), SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth()[SNew(SBox).WidthOverride(250).HAlign(HAlign_Left)[Sprite(Art, Size)]]
			+ SHorizontalBox::Slot().FillWidth(1).HAlign(HAlign_Right).VAlign(VAlign_Center)[Number(Delay, 32, Ink, Value, Whole)]);
	};

	// This chart's best rounds
	TSharedRef<SVerticalBox> Table = SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight()[Text(TEXT("YOUR TOP SCORES"), 15, Cyan, "Bold", 160)]
		+ SVerticalBox::Slot().AutoHeight().Padding(0, 2, 0, 12)[Text(FString::Printf(TEXT("%s, %s"), Quint::PartNames[Q->RunPart], Quint::LevelNames[Run.Level]), 12, Soft)];
	const FQuintRecord* Record = Q->Save().Records.Find(UQuintLibrary::ScoreKey(Song, Q->RunPart, Run.Level));
	for (int32 Index = 0; Record && Index < Record->Top.Num(); ++Index)
	{
		const FQuintScore& Old = Record->Top[Index];
		const bool bThis = Q->bRecorded && Index == Q->Place;
		Table->AddSlot().AutoHeight().Padding(0, 3)[Enter(Q, 1.0 + Index * 0.09, FVector2D(80, 0), SNew(SBorder).BorderImage(RowBrush(bThis ? 2 : 0)).Padding(FMargin(14, 8))
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)[SNew(SBox).WidthOverride(32)[Text(FString::FromInt(Index + 1), 17, Index ? Soft : Gold)]]
			+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()[Text(FString::FormatAsNumber(Old.Score), 19, bThis ? FLinearColor::White : Ink)]
				+ SVerticalBox::Slot().AutoHeight()[Text(FString::Printf(TEXT("%.1f%%  %s"), Old.Accuracy * 100, Old.bAllPerfect ? TEXT("ALL PERFECT") : Old.bFullCombo ? TEXT("FULL COMBO") : *FString::Printf(TEXT("%d STREAK"), Old.BestStreak)), 11, Old.bFullCombo ? Mint : Soft)]]
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)[Text(Old.Date.GetTicks() ? Old.Date.ToString(TEXT("%d.%m.%y")) : FString(), 11, Soft)]
		])];
	}
	if (!Record) Table->AddSlot().AutoHeight()[Text(TEXT("Nothing yet"), 14, Soft)];
	else Table->AddSlot().FillHeight(1).VAlign(VAlign_Bottom)[Text(FString::Printf(TEXT("PLAYED %d %s"), Record->Plays, Record->Plays == 1 ? TEXT("TIME") : TEXT("TIMES")), 12, Soft, "Bold", 100)];

	const FString Line = Q->BestLine();
	TSharedRef<SCanvas> Canvas = SNew(SCanvas)
		+ SCanvas::Slot().Position(FVector2D(960, 44)).Size(FVector2D(1500, 60)).HAlign(HAlign_Center)[Enter(Q, 0, FVector2D(0, -50), SNew(SBox).HAlign(HAlign_Center)[Text(Song.Title.Left(60), 34)])]
		+ SCanvas::Slot().Position(FVector2D(960, 104)).Size(FVector2D(1500, 40)).HAlign(HAlign_Center)
		[Enter(Q, 0.1, FVector2D(0, -40), SNew(SBox).HAlign(HAlign_Center)[Text(FString::Printf(TEXT("%s   /   %s   /   %s"), *Song.Artist, Quint::PartNames[Q->RunPart], Quint::LevelNames[Run.Level]), 17, Soft)])]
		+ SCanvas::Slot().Position(FVector2D(60, 196)).Size(FVector2D(440, 487))[Stamp(Q, 0.25, FVector2D(440, 487), Q->Art(*(TEXT("rank_") + Rank)), 7)]
		+ SCanvas::Slot().Position(FVector2D(540, 180)).Size(FVector2D(800, 672))
		[
			Enter(Q, 0.15, FVector2D(0, 70), Panelled(FMargin(44, 30), SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[Text(TEXT("SCORE"), 15, Cyan, "Bold", 200)]
					+ SHorizontalBox::Slot().AutoWidth()[Line.IsEmpty() ? SNullWidget::NullWidget : Counting(Q, 1.1, 17, Q->bNewBest ? Mint : FLinearColor(1.f, 0.62f, 0.25f), [=](double) { return Line; }, 0.1)]
				]
				+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Left).Padding(-10, 8, 0, 20)[SNew(SQuintDigits).Game(Q).Value(Run.Score).Height(120)]
				+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 20)
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().FillWidth(1)[Stat(TEXT("ACCURACY"), Number(0.6, 32, Cyan, Run.FinalAccuracy() * 100, [](double V) { return FString::Printf(TEXT("%.2f%%"), V); }))]
					+ SHorizontalBox::Slot().FillWidth(1)[Stat(TEXT("NOTES HIT"), Number(0.7, 32, Ink, Run.Hits, [Total = Run.Notes.Num()](double V) { return FString::Printf(TEXT("%s / %s"), *FString::FormatAsNumber(FMath::RoundToInt32(V)), *FString::FormatAsNumber(Total)); }))]
					+ SHorizontalBox::Slot().AutoWidth()[Stat(TEXT("BEST STREAK"), Number(0.8, 32, Gold, Run.BestStreak, Whole))]
				]
				+ SVerticalBox::Slot().AutoHeight()[Count("judge_perfect", FVector2D(230, 67), Run.Perfects)]
				+ SVerticalBox::Slot().AutoHeight()[Count("judge_great", FVector2D(190, 67), Run.Greats)]
				+ SVerticalBox::Slot().AutoHeight()[Count("judge_good", FVector2D(183, 67), Run.Goods)]
				+ SVerticalBox::Slot().AutoHeight()[Count("judge_miss", FVector2D(167, 67), Run.Notes.Num() - Run.Hits)]))
		]
		+ SCanvas::Slot().Position(FVector2D(1364, 180)).Size(FVector2D(500, 672))[Enter(Q, 0.3, FVector2D(90, 0), Panelled(FMargin(26, 26), Table))]
		+ SCanvas::Slot().Position(FVector2D(1140, 886)).Size(FVector2D(360, 154))[Enter(Q, 0.7, FVector2D(0, 120), Button(Q->Art("btn_retry"), FVector2D(360, 154), TEXT("Play again"), [Q] { Q->Restart(); }))]
		+ SCanvas::Slot().Position(FVector2D(1504, 886)).Size(FVector2D(360, 154))[Enter(Q, 0.8, FVector2D(0, 120), Button(Q->Art("btn_back"), FVector2D(360, 154), TEXT("Back to songs"), [Q] { Q->Go(EQuintScreen::Songs); }))];
	if (Run.IsFullCombo())
	{
		const bool bPerfect = Run.IsAllPerfect();
		const FVector2D Size = bPerfect ? FVector2D(690, 180) : FVector2D(690, 148);
		Canvas->AddSlot().Position(FVector2D(60, 880)).Size(Size)[Stamp(Q, 0.6, Size, Q->Art(bPerfect ? "banner_ap" : "banner_fc"))];
	}
	return Canvas;
}

// ---------------------------------------------------------------- settings

/** The keys of every difficulty: two for each colour, with Easy and Normal able to follow Expert. */
TSharedRef<SWidget> SQuintRoot::KeySettings()
{
	AQuintGame* Q = Game.Get();
	UQuintSave* S = &Q->Save();
	TSharedRef<SVerticalBox> Page = SNew(SVerticalBox);
	auto KeyText = [=](TFunction<FKey()> Get, int32 Slot, int32 Size)
	{
		return SNew(STextBlock).ColorAndOpacity(Ink).Visibility(EVisibility::HitTestInvisible)
			.Font_Lambda([=] { const int32 Long = Get().IsValid() ? Get().GetDisplayName(false).ToString().Len() : 1; return Font("Bold", Long > 6 ? Size * 5 / 10 : Long > 3 ? Size * 7 / 10 : Size); })
			.Text_Lambda([=] { return Q->ListeningPad == Slot ? FText() : Get().IsValid() ? FText::FromString(Get().GetDisplayName(false).ToString().ToUpper()) : FText::FromString(TEXT("+")); });
	};
	struct FGroup { int32 Set, Level; const TCHAR* Name; };
	for (const FGroup& Group : { FGroup{ 2, 3, TEXT("EXPERT") }, FGroup{ 1, 2, TEXT("NORMAL AND HARD") }, FGroup{ 0, 0, TEXT("EASY") } })
	{
		const int32 Set = Group.Set;
		auto Follows = [=] { return Set < UQuintSave::ExpertKeys && S->KeysFollow[Set]; };
		TSharedRef<SHorizontalBox> Row = SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center)[SNew(SBox).WidthOverride(340)[SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight()[Text(Group.Name, 19)]
				+ SVerticalBox::Slot().AutoHeight().Padding(0, 2, 0, 4)[Text(FString::Printf(TEXT("%d COLOURS"), Quint::LevelLanes[Group.Level]), 12, Soft, "Bold", 100)]
				+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Left).Padding(-8, 0)[Set == UQuintSave::ExpertKeys ? SNullWidget::NullWidget
					: Choice(TEXT("SAME AS EXPERT"), FVector2D(250, 62), Follows, [=]
					{
						// Starting apart from Expert starts from a copy of it.
						if (!S->KeysFollow[Set]) S->KeysFollow[Set] = 1;
						else { S->KeySet[Set] = S->KeySet[UQuintSave::ExpertKeys]; S->KeysFollow[Set] = 0; }
						Q->ListenForKey(INDEX_NONE);
						Q->ApplySettings(false);
					})]]];
		for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
		{
			TSharedRef<SHorizontalBox> Pair = SNew(SHorizontalBox);
			for (int32 Which = 0; Which < 2; ++Which)
			{
				const int32 Slot = AQuintGame::KeySlot(Set, Pad, Which);
				const double Size = Which ? 92 : 112;
				Pair->AddSlot().AutoWidth().VAlign(VAlign_Bottom)[SNew(SOverlay)
					+ SOverlay::Slot()[SNew(SQuintButton).Size(FVector2D(Size, Size)).Brush_Lambda([=] { return Q->Art(Q->ListeningPad == Slot ? "key_wait" : "key_blank"); })
						.Label(FText::FromString(Which ? TEXT("Second key (Delete clears it)") : TEXT("Main key"))).Usable_Lambda([=] { return !Follows(); }).Click([=] { Q->ListenForKey(Slot); })]
					+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)[KeyText([=] { return S->KeysOf(Set).Slot(Pad, Which); }, Slot, Which ? 17 : 23)]];
			}
			Row->AddSlot().AutoWidth().Padding(4, 0)[SNew(SBox).WidthOverride(216).Visibility(Quint::UsesPad(Group.Level, Pad) ? EVisibility::SelfHitTestInvisible : EVisibility::Hidden)[SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight().Padding(10, 0, 14, 0)[SNew(SBox).HeightOverride(5)[SNew(SImage).Image(FCoreStyle::Get().GetBrush("WhiteBrush")).ColorAndOpacity_Lambda([=] { return FSlateColor(Q->PadColors()[Pad]); })]]
				+ SVerticalBox::Slot().AutoHeight()[Pair]]];
		}
		Page->AddSlot().AutoHeight().Padding(0, 4)[SNew(SBorder).BorderImage(RowBrush(0)).Padding(FMargin(22, 10))[Row]];
	}
	auto Single = [=, this](const TCHAR* Name, int32 Slot, FKey* Key)
	{
		return SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth().VAlign(VAlign_Center).Padding(4, 0, 10, 0)[Text(Name, 14, Soft * 1.4f)]
			+ SHorizontalBox::Slot().AutoWidth()[SNew(SOverlay)
				+ SOverlay::Slot()[Button(TAttribute<const FSlateBrush*>::CreateLambda([=] { return Q->Art(Q->ListeningPad == Slot ? "btn_active" : "btn_idle"); }), FVector2D(200, 68), Name, [=] { Q->ListenForKey(Slot); })]
				+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)[SNew(STextBlock).Font(Font("Bold", 15)).ColorAndOpacity(Ink).Visibility(EVisibility::HitTestInvisible).Text_Lambda([=]
				{
					return FText::FromString(Q->ListeningPad == Slot ? FString(TEXT("PRESS A KEY")) : Key->GetDisplayName(false).ToString().ToUpper());
				})]];
	};
	Page->AddSlot().AutoHeight().Padding(0, 14, 0, 0)
	[
		SNew(SHorizontalBox)
		+ SHorizontalBox::Slot().AutoWidth()[Single(TEXT("USE ABILITY"), AQuintGame::PowerSlot, &S->PowerKey)]
		+ SHorizontalBox::Slot().AutoWidth().Padding(26, 0, 0, 0)[Single(TEXT("TALK"), AQuintGame::TalkSlot, &S->TalkKey)]
		+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center).Padding(24, 0)[SNew(STextBlock).Font(Font("Bold", 13)).AutoWrapText(true)
			.ColorAndOpacity_Lambda([=] { return FSlateColor(Q->Message.IsEmpty() ? Soft : Pink); })
			.Text_Lambda([=] { return FText::FromString(!Q->Message.IsEmpty() ? Q->Message : Q->ListeningPad != INDEX_NONE ? FString(TEXT("Press a key. Escape cancels, Delete clears a second key.")) : FString(TEXT("Each colour can have two keys."))); })]
		+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_idle"), FVector2D(200, 68), TEXT("RESET KEYS"), [=]
		{
			const UQuintSave* Default = GetDefault<UQuintSave>();
			S->KeySet.Init(FQuintKeySet(), UQuintSave::KeySets);
			S->KeysFollow = Default->KeysFollow;
			S->PowerKey = Default->PowerKey;
			S->TalkKey = Default->TalkKey;
			Q->ListenForKey(INDEX_NONE);
			Q->ApplySettings(false);
		}, true)]
	];
	return Page;
}

TSharedRef<SWidget> SQuintRoot::Settings()
{
	AQuintGame* Q = Game.Get();
	UQuintSave* S = &Q->Save();
	TSharedRef<SVerticalBox> Left = SNew(SVerticalBox), Right = SNew(SVerticalBox);
	auto Heading = [](TSharedRef<SVerticalBox> Column, const TCHAR* Name) { Column->AddSlot().AutoHeight().Padding(0, 14, 0, 8)[Text(Name, 14, Cyan, "Bold", 200)]; };
	auto Hint = [](TSharedRef<SVerticalBox> Column, const TCHAR* Words)
	{
		Column->AddSlot().AutoHeight().Padding(0, 2, 0, 10)[SNew(STextBlock).Font(Font("Regular", 13)).ColorAndOpacity(Soft * 1.3f).AutoWrapText(true).Text(FText::FromString(Words))];
	};
	auto Slider = [&](TSharedRef<SVerticalBox> Column, const TCHAR* Name, float Min, float Max, float Step, float* Value, TFunction<FString(float)> Show, TFunction<void()> Changed)
	{
		Column->AddSlot().AutoHeight().Padding(0, 8, 0, 0)
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().FillWidth(1)[Text(Name, 17)]
			+ SHorizontalBox::Slot().AutoWidth()[Text(TAttribute<FText>::CreateLambda([=] { return FText::FromString(Show(*Value)); }), 17, Cyan)]
		];
		Column->AddSlot().AutoHeight().Padding(0, 6)[SNew(SBox).HeightOverride(64)
			[SNew(SQuintSlider).Game(Q).Min(Min).Max(Max).Step(Step).Get([=] { return *Value; }).Set([=](float New) { *Value = New; Changed(); })]];
	};
	auto Toggle = [&](TSharedRef<SVerticalBox> Column, const TCHAR* Name, bool* Value, bool bVideo)
	{
		Column->AddSlot().AutoHeight().Padding(0, 4)
		[
			SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[Text(Name, 17)]
			+ SHorizontalBox::Slot().AutoWidth()[Button(TAttribute<const FSlateBrush*>::CreateLambda([=] { return Q->Art(*Value ? "toggle_on" : "toggle_off"); }),
				FVector2D(144, 69), Name, [=] { *Value = !*Value; Q->ApplySettings(bVideo); })]
		];
	};
	auto Pick = [&](TSharedRef<SVerticalBox> Column, const TCHAR* Name, TArray<const TCHAR*> Names, int32* Value, bool bVideo)
	{
		TSharedRef<SHorizontalBox> Line = SNew(SHorizontalBox) + SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[Text(Name, 17)];
		for (int32 Index = 0; Index < Names.Num(); ++Index)
		{
			Line->AddSlot().AutoWidth()[Choice(Names[Index], FVector2D(164, 62), [=] { return *Value == Index; }, [=] { *Value = Index; Q->ApplySettings(bVideo); })];
		}
		Column->AddSlot().AutoHeight().Padding(0, 6)[Line];
	};
	auto Percent = [](float V) { return FString::Printf(TEXT("%.0f%%"), V * 100); };

	static const TCHAR* const Pages[] = { TEXT("SOUND"), TEXT("NOTES"), TEXT("KEYS"), TEXT("DISPLAY"), TEXT("MUSIC FOLDERS") };
	TSharedRef<SWidget> Body = SNullWidget::NullWidget;
	switch (SettingsPage)
	{
	case 0:
		Heading(Left, TEXT("MUSIC"));
		Slider(Left, TEXT("Volume"), 0, 1, 0.01f, &S->Volume, Percent, [=] { S->bMuted = false; Q->ApplySettings(false); });
		Slider(Left, TEXT("Audio offset"), -200, 200, 5, &S->AudioOffsetMs, [](float V) { return FString::Printf(TEXT("%+.0f ms"), V); }, [] {});
		Hint(Left, TEXT("Raise the audio offset if you hear the music after the notes land, for example on Bluetooth headphones."));
		Heading(Right, TEXT("VOICE CHAT"));
		Pick(Right, TEXT("Microphone"), { TEXT("OFF"), TEXT("HOLD KEY"), TEXT("ALWAYS ON") }, &S->VoiceMode, false);
		Slider(Right, TEXT("Voice volume"), 0, 1.5f, 0.05f, &S->VoiceVolume, Percent, [=] { Q->ApplySettings(false); });
		break;
	case 1:
	{
		Heading(Left, TEXT("SPACING"));
		Slider(Left, TEXT("Note speed"), 1, 2.5f, 0.05f, &S->NoteSpeed, [](float V) { return FString::Printf(TEXT("%.2fx"), V); }, [=] { Q->ApplySettings(false); });
		Hint(Left, TEXT("Faster notes are further apart, which makes busy songs easier to read. The song itself does not change."));
		Heading(Left, TEXT("COLOURS"));
		for (int32 Index = 0; Index < Quint::NumSchemes; ++Index)
		{
			TSharedRef<SHorizontalBox> Line = SNew(SHorizontalBox)
				+ SHorizontalBox::Slot().AutoWidth()[Choice(Quint::Schemes[Index].Name, FVector2D(210, 72), [=] { return S->Scheme == Index; }, [=] { S->Scheme = Index; Q->ApplySettings(false); })];
			for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
			{
				Line->AddSlot().AutoWidth().VAlign(VAlign_Center).Padding(7, 0)[SNew(SQuintPaint).Size(FVector2D(62, 44)).Draw([Color = Quint::Schemes[Index].Pads[Pad], S, Index, Pad](FPainter& P, FVector2D Size)
				{
					static const FSlateRoundedBoxBrush Tile(FLinearColor::White, 9.f), Inner(FLinearColor(0.004f, 0.008f, 0.016f), 6.f);
					const double Hop = S->Scheme == Index ? 1 + 0.12 * FMath::Max(0.0, Motion.Wave(5, -Pad * 0.8)) : 0.94;
					P.Spin(&Tile, Size / 2, Size, Color, Hop);
					++P.Layer;
					P.Spin(&Inner, Size / 2, Size - 14, FLinearColor(0.004f, 0.008f, 0.016f), Hop);
				})];
			}
			Left->AddSlot().AutoHeight().Padding(0, 3)[Line];
		}
		Heading(Right, TEXT("PREVIEW"));
		Right->AddSlot().AutoHeight()[SNew(SQuintPaint).Size(FVector2D(700, 470)).Draw([Q, S](FPainter& P, FVector2D Size)
		{
			// The same spacing the real highway has at this speed
			FLanes Lanes{ FVector2D(90, 6), FVector2D(Size.X - 180, Size.Y - 90) };
			FMesh M(P);
			const FLinearColor* Colors = Q->PadColors();
			Lanes.Track(M, Colors);
			static const int32 Tune[] = { 0, 2, 4, 1, 3, 2, 0, 4, 3, 1, 2, 4 };
			constexpr double Gap = 0.26;
			const double Ahead = Quint::ScrollTime / S->NoteSpeed, Time = Q->Clock;
			const int32 First = FMath::CeilToInt32(Time / Gap);
			for (int32 Beat = First + int32(Ahead / Gap); Beat >= First; --Beat) { const int32 Pad = Tune[Beat % 12]; Lanes.Note(M, Pad, (Beat * Gap - Time) / Ahead, -1, Colors[Pad]); }
			for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
			{
				const bool bLast = Tune[(First + 11) % 12] == Pad;
				const float Flash = bLast ? float(FMath::Exp(-(Time - (First - 1) * Gap) * 14)) : 0;
				M.Quad(Lanes.Point(Pad + 0.07, 0.05), Lanes.Point(Pad + 0.93, 0.05), Lanes.Point(Pad + 0.95, -0.05), Lanes.Point(Pad + 0.05, -0.05), FMath::Lerp(Colors[Pad], FLinearColor::White, Flash).CopyWithNewOpacity(0.45f + 0.55f * Flash));
			}
			M.Draw();
		})];
		Toggle(Right, TEXT("Curved track"), &S->bCurved, false);
		break;
	}
	case 2: Body = KeySettings(); break;
	case 3:
		Heading(Left, TEXT("STAGE"));
		Pick(Left, TEXT("Venue"), { TEXT("STUDIO"), TEXT("ROOFTOP") }, &S->Stage, false);
		Toggle(Left, TEXT("Reduced motion"), &S->bReducedMotion, false);
		Hint(Left, TEXT("Calms the backgrounds, screen changes, celebrations and camera."));
		Heading(Right, TEXT("PICTURE"));
		Pick(Right, TEXT("Quality"), { TEXT("LOW"), TEXT("MEDIUM"), TEXT("HIGH") }, &S->Quality, true);
		Toggle(Right, TEXT("Fullscreen"), &S->bFullscreen, true);
		break;
	default:
	{
		Heading(Left, TEXT("WHERE YOUR SONGS ARE"));
		TSharedRef<SScrollBox> Folders = SNew(SScrollBox);
		for (const FString& Folder : Q->Library->BuiltInFolders()) Folders->AddSlot().Padding(0, 6)[SNew(STextBlock).Text(FText::FromString(Folder)).Font(Font("Regular", 15)).ColorAndOpacity(Soft * 1.3f).AutoWrapText(true)];
		for (const FString& Folder : S->Folders)
		{
			Folders->AddSlot().Padding(0, 3)
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[SNew(STextBlock).Text(FText::FromString(Folder)).Font(Font("Regular", 15)).ColorAndOpacity(Ink).AutoWrapText(true)]
				+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_idle"), FVector2D(150, 54), TEXT("REMOVE"), [=] { Q->Library->RemoveFolder(Folder); }, true)]
			];
		}
		Left->AddSlot().AutoHeight()[SNew(SBox).MaxDesiredHeight(480)[Folders]];
		Heading(Right, TEXT("LIBRARY"));
		Right->AddSlot().AutoHeight().Padding(0, 0, 0, 14)[Text(TAttribute<FText>::CreateLambda([Q]
		{
			const UQuintLibrary& L = *Q->Library;
			return FText::FromString(L.IsScanning() ? FString::Printf(TEXT("READING %d / %d"), L.ScanDone(), L.ScanTotal()) : FString::Printf(TEXT("%d SONGS"), L.Songs.Num()));
		}), 30)];
		Right->AddSlot().AutoHeight()[SNew(SHorizontalBox)
			+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_active"), FVector2D(280, 96), TEXT("ADD FOLDER"), [Q] { Q->Library->AddFolder(); }, true)]
			+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_idle"), FVector2D(280, 96), TEXT("RESCAN"), [Q] { Q->Library->Rescan(); }, true)]];
		break;
	}
	}
	if (SettingsPage != 2) Body = SNew(SHorizontalBox)
		+ SHorizontalBox::Slot().FillWidth(1).Padding(0, 0, 40, 0)[Left]
		+ SHorizontalBox::Slot().FillWidth(1).Padding(40, 0, 0, 0)[Right];
	TSharedRef<SHorizontalBox> Tabs = SNew(SHorizontalBox);
	for (int32 Index = 0; Index < UE_ARRAY_COUNT(Pages); ++Index)
	{
		Tabs->AddSlot().AutoWidth()[Choice(Pages[Index], FVector2D(238, 78), [=, this] { return SettingsPage == Index; }, [=, this]
		{
			SettingsPage = Index;
			Q->ListenForKey(INDEX_NONE);
			Q->ShownAt = Q->Clock;
			Refresh();
		})];
	}

	static const FSlateRoundedBoxBrush Sheet(FLinearColor(0.003f, 0.008f, 0.018f, 0.955f), 16.f, FLinearColor(0.04f, 0.42f, 0.58f), 2.f);
	return SNew(SCanvas) + SCanvas::Slot().Position(FVector2D(140, 50)).Size(FVector2D(1640, 980))
	[
		SNew(SOverlay)
		+ SOverlay::Slot()[SNew(SBorder).BorderImage(&Sheet).Padding(FMargin(56, 26, 56, 24))
		[
			SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight()
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot().FillWidth(1).VAlign(VAlign_Center)[Text(TEXT("SETTINGS"), 34, Ink, "Bold", 120)]
				+ SHorizontalBox::Slot().AutoWidth()[Button(Q->Art("btn_back"), FVector2D(236, 101), TEXT("Back"), [Q] { Q->OpenSettings(false); })]
			]
			+ SVerticalBox::Slot().AutoHeight().Padding(-10, 6, 0, 14)[Tabs]
			+ SVerticalBox::Slot().FillHeight(1)[Enter(Q, 0, FVector2D(50, 0), Body)]
		]]
		+ SOverlay::Slot()[SNew(SQuintPaint).Draw([](FPainter& P, FVector2D Size)
		{
			if (!Motion.bCalm) P.Runner(FVector2D(1, 1), Size - 2, 14, Motion.Clock * 0.05, Cyan, Pink, 3);
		})]
	];
}
