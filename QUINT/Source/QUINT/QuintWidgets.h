#pragma once

#include "Brushes/SlateRoundedBoxBrush.h"
#include "Engine/Texture2D.h"
#include "Fonts/CompositeFont.h"
#include "Fonts/FontMeasure.h"
#include "Framework/Application/SlateApplication.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "QuintGame.h"
#include "QuintName.h"
#include "Rendering/DrawElements.h"
#include "Styling/CoreStyle.h"
#include "UObject/StrongObjectPtr.h"
#include "Widgets/Images/SImage.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/Layout/SScrollBox.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/SCanvas.h"
#include "Widgets/SCompoundWidget.h"
#include "Widgets/SOverlay.h"
#include "Widgets/Text/STextBlock.h"

/** Drawing helpers and controls shared by every screen. */
namespace QuintUi
{
	inline const FLinearColor Ink(0.86f, 0.93f, 1.f), Soft(0.36f, 0.48f, 0.60f), Cyan(0.05f, 0.75f, 1.f), Pink(1.f, 0.08f, 0.38f),
		Gold(1.f, 0.48f, 0.05f), Mint(0.05f, 0.95f, 0.6f), Panel(0.004f, 0.010f, 0.022f, 0.88f);

	/** What every animation runs on; the game sets it once per frame. */
	struct FMotion
	{
		double Clock = 0;
		float Beat = 0; // 1 on the beat, falling to 0
		bool bCalm = false; // the player asked for less movement
		float Scale = 1; // of the interface on this screen; letters are fitted to whole pixels, so widths depend on it
		double Wave(double Rate, double Phase = 0) const { return bCalm ? 0 : FMath::Sin(Clock * Rate + Phase); }
	};
	inline FMotion Motion;
	inline double Rise(double T) { return FMath::InterpEaseOut(0.0, 1.0, FMath::Clamp(T, 0.0, 1.0), 3); }
	/** Runs past 1 and settles back. */
	inline double Spring(double T) { return T <= 0 ? 0 : T >= 1 ? 1 : 1 - FMath::Exp(-6 * T) * FMath::Cos(9 * T); }
	/** The same random number in 0..1 every time for the same place. */
	inline double Dice(int32 Index, int32 Salt) { return (MurmurFinalize32(HashCombineFast(uint32(Index) * 2654435761u + 1, uint32(Salt) * 40503u + 7)) & 0xFFFFFF) / double(0x1000000); }

	inline FSlateFontInfo Font(const ANSICHAR* Face, int32 Size, int32 Spacing = 0)
	{
		FSlateFontInfo Info = FCoreStyle::GetDefaultFontStyle(Face, Size);
		Info.LetterSpacing = Spacing;
		return Info;
	}

	inline TSharedRef<STextBlock> Text(TAttribute<FText> Value, int32 Size, FLinearColor Color = Ink, const ANSICHAR* Face = "Bold", int32 Spacing = 0)
	{
		return SNew(STextBlock).Text(Value).Font(Font(Face, Size, Spacing)).ColorAndOpacity(Color);
	}
	inline TSharedRef<STextBlock> Text(const FString& Value, int32 Size, FLinearColor Color = Ink, const ANSICHAR* Face = "Bold", int32 Spacing = 0)
	{
		return Text(TAttribute<FText>(FText::FromString(Value)), Size, Color, Face, Spacing);
	}

	inline TSharedRef<STextBlock> Text(const TCHAR* Value, int32 Size, FLinearColor Color = Ink, const ANSICHAR* Face = "Bold", int32 Spacing = 0)
	{
		return Text(FString(Value), Size, Color, Face, Spacing);
	}

	/** The marker pen of the name easter egg. Letters it lacks come from the usual font. */
	inline FSlateFontInfo NameFont(const FQuintName& Name, int32 Size)
	{
		if (!Name.bMarker) return Font("Bold", Size);
		static const TSharedRef<const FCompositeFont> Pen = []
		{
			TSharedRef<FCompositeFont> Made = MakeShared<FStandaloneCompositeFont>();
			const FSlateFontInfo Usual = Font("Bold", 10);
			*Made = *Usual.GetCompositeFont();
			Made->DefaultTypeface = FTypeface();
			Made->DefaultTypeface.AppendFont("Bold", FPaths::ProjectContentDir() / TEXT("Fonts/PermanentMarker-Regular.ttf"), EFontHinting::Default, EFontLoadingPolicy::LazyLoad);
			return Made;
		}();
		return FSlateFontInfo(Pen, FMath::RoundToInt32(Size * 1.12), "Bold");
	}
	/** A line with a player's name in it, drawn the way they chose. */
	inline TSharedRef<SWidget> Named(const FString& Before, const FString& Raw, const FString& After, int32 Size, FLinearColor Color = Ink)
	{
		const FQuintName Name(Raw);
		TSharedRef<SHorizontalBox> Line = SNew(SHorizontalBox);
		if (!Before.IsEmpty()) Line->AddSlot().AutoWidth().VAlign(VAlign_Center)[Text(Before, Size, Color)];
		Line->AddSlot().FillContentWidth(0, 1).VAlign(VAlign_Center)[SNew(STextBlock).Text(FText::FromString(Name.Text)).Font(NameFont(Name, Size))
			.ColorAndOpacity(Name.Color(Color)).OverflowPolicy(ETextOverflowPolicy::Ellipsis)];
		if (!After.IsEmpty()) Line->AddSlot().AutoWidth().VAlign(VAlign_Center)[Text(After, Size, Color)];
		return Line;
	}

	inline const FSlateBrush* PanelBrush()
	{
		static const FSlateRoundedBoxBrush Brush(Panel, 10.f, FLinearColor(0.03f, 0.30f, 0.42f, 0.8f), 1.5f);
		return &Brush;
	}
	inline const FSlateBrush* RowBrush(int32 Kind)
	{
		static const FSlateRoundedBoxBrush Plain(FLinearColor(0.010f, 0.022f, 0.040f, 0.55f), 6.f);
		static const FSlateRoundedBoxBrush Hover(FLinearColor(0.02f, 0.07f, 0.11f, 0.9f), 6.f, FLinearColor(0.03f, 0.35f, 0.5f, 0.7f), 1.f);
		static const FSlateRoundedBoxBrush Chosen(FLinearColor(0.03f, 0.10f, 0.17f, 0.96f), 6.f, FLinearColor(0.05f, 0.75f, 1.f, 1.f), 2.f);
		return Kind == 2 ? &Chosen : Kind == 1 ? &Hover : &Plain;
	}
	inline FString Clock(double Seconds)
	{
		const int32 Whole = FMath::Max(0, FMath::FloorToInt32(Seconds));
		return FString::Printf(TEXT("%d:%02d"), Whole / 60, Whole % 60);
	}

	// ---- painting helpers in local pixels

	struct FPainter
	{
		const FGeometry& Geometry;
		FSlateWindowElementList& Out;
		int32 Layer;
		float Opacity = 1; // of everything drawn, set by the widgets around this one

		void Box(const FSlateBrush* Brush, FVector2D At, FVector2D Size, FLinearColor Tint = FLinearColor::White)
		{
			FSlateDrawElement::MakeBox(Out, Layer, Geometry.ToPaintGeometry(Size, FSlateLayoutTransform(At)), Brush, ESlateDrawEffect::None, Faded(Tint * Brush->GetTint(FWidgetStyle())));
		}
		FLinearColor Faded(FLinearColor Color) const { Color.A *= Opacity; return Color; }
		void Centered(const FSlateBrush* Brush, FVector2D At, FVector2D Size, FLinearColor Tint = FLinearColor::White) { Box(Brush, At - Size / 2, Size, Tint); }
		void Fill(FVector2D At, FVector2D Size, FLinearColor Color) { Box(FCoreStyle::Get().GetBrush("WhiteBrush"), At, Size, Color); }
		static FVector2D Measure(const FString& Value, const FSlateFontInfo& Info)
		{
			return FVector2D(FSlateApplication::Get().GetRenderer()->GetFontMeasureService()->Measure(Value, Info, Motion.Scale)) / Motion.Scale;
		}
		/** Align is 0 for left, 0.5 for centre, 1 for right. */
		void Label(const FString& Value, FVector2D At, const FSlateFontInfo& Info, FLinearColor Color, float Align = 0)
		{
			const FVector2D Size = Measure(Value, Info);
			At.X -= Size.X * Align;
			FSlateDrawElement::MakeText(Out, Layer, Geometry.ToPaintGeometry(Size, FSlateLayoutTransform(At)), Value, Info, ESlateDrawEffect::None, Faded(Color));
		}
		/** Text around its own middle, scaled and turned. Degrees turn clockwise. */
		void Spin(const FString& Value, FVector2D Middle, const FSlateFontInfo& Info, FLinearColor Color, double Scale, double Degrees = 0)
		{
			const FVector2D Size = Measure(Value, Info);
			const FGeometry Child = Geometry.MakeChild(Size, FSlateLayoutTransform(Middle - Size / 2),
				FSlateRenderTransform(Concatenate(FScale2D(Scale), FQuat2D(FMath::DegreesToRadians(Degrees)))), FVector2D(0.5, 0.5));
			FSlateDrawElement::MakeText(Out, Layer, Child.ToPaintGeometry(), Value, Info, ESlateDrawEffect::None, Faded(Color));
		}
		void Spin(const FSlateBrush* Brush, FVector2D Middle, FVector2D Size, FLinearColor Tint, double Scale, double Degrees = 0)
		{
			const FGeometry Child = Geometry.MakeChild(Size, FSlateLayoutTransform(Middle - Size / 2),
				FSlateRenderTransform(Concatenate(FScale2D(Scale), FQuat2D(FMath::DegreesToRadians(Degrees)))), FVector2D(0.5, 0.5));
			FSlateDrawElement::MakeBox(Out, Layer, Child.ToPaintGeometry(), Brush, ESlateDrawEffect::None, Faded(Tint));
		}
		/** A line with a player's name in it. Returns its width. */
		double Name(const FString& Before, const FString& Raw, const FString& After, FVector2D At, int32 Size, FLinearColor Color, float Align = 0, int32 Letters = 24)
		{
			const FQuintName Who(Raw);
			const FSlateFontInfo Plain = Font("Bold", Size), Own = NameFont(Who, Size);
			const FString Shown = Who.Text.Left(Letters);
			const double First = Before.IsEmpty() ? 0 : Measure(Before, Plain).X, Middle = Measure(Shown, Own).X, Last = After.IsEmpty() ? 0 : Measure(After, Plain).X;
			At.X -= (First + Middle + Last) * Align;
			Label(Before, At, Plain, Color);
			Label(Shown, At + FVector2D(First, (Measure(TEXT("X"), Plain).Y - Measure(TEXT("X"), Own).Y) / 2), Own, Who.Color(Color).CopyWithNewOpacity(Color.A));
			Label(After, At + FVector2D(First + Middle, 0), Plain, Color);
			return First + Middle + Last;
		}
		/** Two lights chasing each other round a box. */
		void Runner(FVector2D At, FVector2D Size, double Cut, double Phase, FLinearColor A, FLinearColor B, float Thickness = 2)
		{
			const FVector2D Corners[] = { { Cut, 0 }, { Size.X - Cut, 0 }, { Size.X, Cut }, { Size.X, Size.Y - Cut }, { Size.X - Cut, Size.Y }, { Cut, Size.Y }, { 0, Size.Y - Cut }, { 0, Cut } };
			double Whole = 0;
			for (int32 Side = 0; Side < 8; ++Side) Whole += FVector2D::Distance(Corners[Side], Corners[(Side + 1) % 8]);
			TArray<FVector2f> Points;
			TArray<FLinearColor> Colors;
			double Gone = 0;
			for (int32 Side = 0; Side < 8; ++Side)
			{
				const FVector2D From = Corners[Side], To = Corners[(Side + 1) % 8];
				const double Long = FVector2D::Distance(From, To);
				const int32 Steps = FMath::Max(1, FMath::CeilToInt32(Long / FMath::Max(14.0, Whole / 90)));
				for (int32 Step = Side ? 1 : 0; Step <= Steps; ++Step)
				{
					const double Way = (Gone + Long * Step / Steps) / Whole;
					const double Da = FMath::Frac(Way - Phase + 1000), Db = FMath::Frac(Way - Phase + 1000.5);
					const float La = float(FMath::Pow(Da, 3.0)), Lb = float(FMath::Pow(Db, 3.0));
					Points.Add(FVector2f(At + FMath::Lerp(From, To, double(Step) / Steps)));
					Colors.Add(Faded((La > Lb ? A : B).CopyWithNewOpacity((La > Lb ? A.A : B.A) * FMath::Max(La, Lb))));
				}
				Gone += Long;
			}
			FSlateDrawElement::MakeLines(Out, Layer, Geometry.ToPaintGeometry(), MoveTemp(Points), MoveTemp(Colors), ESlateDrawEffect::None, FLinearColor::White, true, Thickness);
		}
	};

	/** Coloured shapes gathered into one draw call. */
	struct FMesh
	{
		TArray<FSlateVertex> Vertices;
		TArray<SlateIndex> Indices;
		const FPainter& P;
		explicit FMesh(const FPainter& Painter) : P(Painter) {}

		void Quad(FVector2D A, FVector2D B, FVector2D C, FVector2D D, FLinearColor Ca, FLinearColor Cb, FLinearColor Cc, FLinearColor Cd)
		{
			const SlateIndex First = Vertices.Num();
			auto Add = [this](FVector2D At, FLinearColor Color)
			{
				Vertices.Add(FSlateVertex::Make<ESlateVertexRounding::Disabled>(P.Geometry.GetAccumulatedRenderTransform(), FVector2f(At), FVector2f(0.5f, 0.5f), P.Faded(Color).ToFColor(true)));
			};
			Add(A, Ca); Add(B, Cb); Add(C, Cc); Add(D, Cd);
			Indices.Append({ First, First + 1, First + 2, First, First + 2, First + 3 });
		}
		void Quad(FVector2D A, FVector2D B, FVector2D C, FVector2D D, FLinearColor Color) { Quad(A, B, C, D, Color, Color, Color, Color); }
		void Streak(FVector2D From, FVector2D To, double Width, FLinearColor Start, FLinearColor End)
		{
			const FVector2D Way = (To - From).GetSafeNormal(), Side = FVector2D(-Way.Y, Way.X) * Width / 2;
			Quad(From - Side * 0.3, From + Side * 0.3, To + Side, To - Side, Start, Start, End, End);
		}
		void Draw()
		{
			if (!Indices.Num()) return;
			const FSlateResourceHandle White = FSlateApplication::Get().GetRenderer()->GetResourceHandle(*FCoreStyle::Get().GetBrush("WhiteBrush"));
			FSlateDrawElement::MakeCustomVerts(P.Out, P.Layer, White, Vertices, Indices, nullptr, 0, 0);
			Vertices.Reset();
			Indices.Reset();
		}
	};

	// ---- a picture that can be pressed

	class SQuintButton : public SCompoundWidget
	{
	public:
		SLATE_BEGIN_ARGS(SQuintButton) : _ShowLabel(false), _Usable(true), _Tint(FLinearColor::White) {}
			SLATE_ATTRIBUTE(const FSlateBrush*, Brush)
			SLATE_ARGUMENT(FVector2D, Size)
			SLATE_ARGUMENT(FText, Label)
			SLATE_ARGUMENT(bool, ShowLabel)
			SLATE_ATTRIBUTE(bool, Usable)
			SLATE_ATTRIBUTE(FLinearColor, Tint)
			SLATE_ARGUMENT(TFunction<void()>, Click)
		SLATE_END_ARGS()

		void Construct(const FArguments& Args)
		{
			Click = Args._Click;
			Usable = Args._Usable;
			SetColorAndOpacity(Args._Tint);
			SetCursor(EMouseCursor::Hand);
			SetToolTipText(Args._ShowLabel ? FText() : Args._Label);
#if WITH_ACCESSIBILITY
			SetAccessibleBehavior(EAccessibleBehavior::Custom, Args._Label);
#endif
			Brush = Args._Brush;
			Shape = Args._Size;
			Phase = FMath::FRand();
			TSharedRef<SOverlay> Layers = SNew(SOverlay)
				+ SOverlay::Slot()[SNew(SImage).Image_Lambda([this] { return Look ? &Lit : Brush.Get(); }).ColorAndOpacity_Lambda([this] { return FSlateColor(Shade()); })];
			if (Args._ShowLabel)
			{
				// Long labels shrink to stay inside the slanted ends of the art.
				int32 Points = FMath::RoundToInt32(Args._Size.Y * 0.24);
				while (Points > 8 && FPainter::Measure(Args._Label.ToString(), Font("Bold", Points)).X * 1.06 > Args._Size.X * 0.68) --Points;
				Layers->AddSlot().HAlign(HAlign_Center).VAlign(VAlign_Center)
				[SNew(STextBlock).Text(Args._Label).Font(Font("Bold", Points, 60))
					.ColorAndOpacity_Lambda([this] { return FSlateColor(!Usable.Get() ? Soft * 0.7f : FMath::Lerp(bMain ? Ink * 0.86f : Soft * 1.35f, FLinearColor::White, Hot)); })];
			}
			ChildSlot[SNew(SBox).WidthOverride(Args._Size.X).HeightOverride(Args._Size.Y)[Layers]];
			SetRenderTransformPivot(FVector2D(0.5, 0.5));
			SetRenderTransform(TAttribute<TOptional<FSlateRenderTransform>>::CreateLambda([this]() -> TOptional<FSlateRenderTransform>
			{
				return FSlateRenderTransform(FScale2D(1 + 0.05f * Hot - 0.07f * Press + (bMain && Look ? 0.012f * Motion.Beat * (1 - Hot) : 0)));
			}));
		}
		virtual void Tick(const FGeometry&, const double, const float Delta) override
		{
			const bool bUsable = Usable.Get(), bOver = IsHovered() && bUsable;
			Hot = FMath::FInterpTo(Hot, bOver ? 1.f : 0.f, Delta, 14);
			Press = FMath::FInterpTo(Press, bDown ? 1.f : 0.f, Delta, 28);
			// Framed buttons are drawn by a material that sends their lights round the edge.
			UTexture2D* Art = Cast<UTexture2D>(Brush.Get() ? Brush.Get()->GetResourceObject() : nullptr);
			if (Art != Worn)
			{
				Worn = Art;
				const FString Name = Art ? Art->GetName() : FString();
				Look = nullptr;
				bMain = Name == TEXT("btn_active") || Name == TEXT("btn_play");
				bPlain = Name == TEXT("btn_idle");
				if (Name.StartsWith(TEXT("btn_")))
				{
					if (!Kept) Kept.Reset(UMaterialInstanceDynamic::Create(LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Materials/M_UiButton.M_UiButton")), GetTransientPackage()));
					Look = Kept.Get();
					Look->SetTextureParameterValue("Tex", Art);
					Look->SetScalarParameterValue("Aspect", Shape.X / Shape.Y);
					const bool bBack = Name == TEXT("btn_back"), bRetry = Name == TEXT("btn_retry"), bSettings = Name == TEXT("btn_settings");
					Look->SetVectorParameterValue("ColA", bBack ? FLinearColor(0.62f, 0.12f, 1.f) : bRetry ? FLinearColor(0.03f, 1.f, 0.55f) : FLinearColor(0.05f, 0.75f, 1.f));
					Look->SetVectorParameterValue("ColB", bBack ? FLinearColor(1.f, 0.10f, 0.75f) : bRetry ? FLinearColor(0.05f, 0.75f, 1.f) : bSettings ? FLinearColor(0.10f, 0.30f, 1.f) : FLinearColor(1.f, 0.06f, 0.35f));
					Lit.SetResourceObject(Look);
					Lit.DrawAs = ESlateBrushDrawType::Image;
				}
			}
			if (!Look) return;
			// Three looks: plain, the main one of its group at rest, and whichever is under the mouse.
			if (!Motion.bCalm) Phase = FMath::Frac(Phase + Delta * (0.11f + 0.34f * Hot));
			const float Rest = !bUsable ? 0.f : bPlain ? 0.f : bMain ? 0.85f + 0.3f * Motion.Beat : 0.6f;
			Look->SetScalarParameterValue("Phase", Phase);
			Look->SetScalarParameterValue("Glow", FMath::Lerp(Rest, 1.6f, Hot));
			Look->SetScalarParameterValue("Fill", (bMain ? 0.05f : 0.f) + 0.16f * Hot);
			Look->SetScalarParameterValue("Sheen", Motion.bCalm || Hot < 0.05f ? -1.f : float(FMath::Fmod(Motion.Clock, 1.3) / 1.3 * 1.8 - 0.3));
		}
		virtual FReply OnMouseButtonDown(const FGeometry&, const FPointerEvent& Event) override
		{
			if (Event.GetEffectingButton() != EKeys::LeftMouseButton || !Usable.Get()) return FReply::Unhandled();
			bDown = true;
			return FReply::Handled().CaptureMouse(AsShared());
		}
		virtual FReply OnMouseButtonDoubleClick(const FGeometry& Geometry, const FPointerEvent& Event) override { return OnMouseButtonDown(Geometry, Event); }
		virtual FReply OnMouseButtonUp(const FGeometry& Geometry, const FPointerEvent& Event) override
		{
			if (!bDown) return FReply::Unhandled();
			bDown = false;
			// The click may replace this widget, so work from a copy.
			const TFunction<void()> Action = Click;
			const TSharedRef<SWidget> KeepAlive = AsShared();
			if (Geometry.IsUnderLocation(Event.GetScreenSpacePosition()) && Action) Action();
			return FReply::Handled().ReleaseMouseCapture();
		}

	private:
		FLinearColor Shade() const
		{
			if (!Usable.Get()) return FLinearColor(0.35f, 0.35f, 0.4f, 0.45f);
			const float Level = FMath::Lerp(0.92f, 1.25f, Hot) - 0.3f * Press;
			return FLinearColor(Level, Level, Level);
		}
		TAttribute<const FSlateBrush*> Brush;
		FSlateBrush Lit;
		TStrongObjectPtr<UMaterialInstanceDynamic> Kept;
		UMaterialInstanceDynamic* Look = nullptr;
		UTexture2D* Worn = nullptr; // only compared, never used
		FVector2D Shape;
		float Phase = 0, Hot = 0, Press = 0;
		bool bMain = false, bPlain = true;
		TFunction<void()> Click;
		TAttribute<bool> Usable;
		bool bDown = false;
	};

	/** Scores, abilities and the battle feed over a shared round. */
	void PaintOnlineRound(FPainter& P, AQuintGame& Game);
}
