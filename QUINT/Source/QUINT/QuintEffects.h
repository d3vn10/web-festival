#pragma once

#include "QuintWidgets.h"

/** The moving parts of the interface: backgrounds, screen changes, entrances, covers, numbers and the finale. */
namespace QuintUi
{
	/** Slides and fades a widget in after its screen appears. Keyed to the screen, so rebuilding a list does not replay it. */
	TSharedRef<SWidget> Enter(AQuintGame* Game, double Delay, FVector2D From, TSharedRef<SWidget> Inside);
	/** The usual panel, with lights travelling along its edge. */
	TSharedRef<SWidget> Panelled(FMargin Padding, TSharedRef<SWidget> Inside);
	/** A picture that floats a little and jumps in when its screen appears. */
	TSharedRef<SWidget> Stamp(AQuintGame* Game, double Delay, FVector2D Size, const FSlateBrush* Art, double Float = 4);

	/** Only paints; never in the way of the mouse. */
	class SQuintPaint : public SLeafWidget
	{
	public:
		SLATE_BEGIN_ARGS(SQuintPaint) : _Size(FVector2D::ZeroVector) { _Visibility = EVisibility::HitTestInvisible; }
			SLATE_ARGUMENT(FVector2D, Size)
			SLATE_ARGUMENT(TFunction<void(FPainter&, FVector2D)>, Draw)
		SLATE_END_ARGS()
		void Construct(const FArguments& Args) { Size = Args._Size; Draw = Args._Draw; }
		virtual FVector2D ComputeDesiredSize(float) const override { return Size; }
		virtual int32 OnPaint(const FPaintArgs&, const FGeometry& G, const FSlateRect&, FSlateWindowElementList& Out, int32 Layer, const FWidgetStyle& Style, bool) const override
		{
			FPainter P{ G, Out, Layer, Style.GetColorAndOpacityTint().A };
			Draw(P, G.GetLocalSize());
			return P.Layer;
		}

	private:
		FVector2D Size;
		TFunction<void(FPainter&, FVector2D)> Draw;
	};

	/** A song cover in its frame. */
	TSharedRef<SWidget> CoverArt(AQuintGame* Game, const FSlateBrush* Cover, double Size, const double* ChangedAt);
	/** Text that counts up to its value when the screen appears and lands with a kick. Show is given 0..1. */
	TSharedRef<SWidget> Counting(AQuintGame* Game, double Delay, int32 Size, FLinearColor Color, TFunction<FString(double)> Show, double Seconds = 0.8);
	/** A small equaliser that follows the music. */
	TSharedRef<SWidget> Bars(AQuintGame* Game, FVector2D Size, int32 Count);

	void PaintBackdrop(FPainter& P, FVector2D Size, AQuintGame& Game, const FSlateBrush* Image, float Dim, float Life);
	/** Style 0 is for menus, 1 for walking on stage, 2 for the end of a song. Age counts from the start of the change. */
	constexpr double CoverTime = 0.26, RevealTime = 0.46;
	void PaintWipe(FPainter& P, FVector2D Size, AQuintGame& Game, int32 Style, bool bBack, double Age);
	void PaintFinale(FPainter& P, AQuintGame& Game);

	/** A small highway in perspective, for other players' rounds and the settings preview. */
	struct FLanes
	{
		FVector2D At, Size;
		int32 Level = Quint::NumLevels - 1;
		/** Edge runs from 0 to the number of lanes, each a fifth of Size wide; Depth 0 at the pads to 1 at the far end. */
		FVector2D Point(double Edge, double Depth) const;
		void Track(FMesh& M, const FLinearColor* Colors) const;
		void Note(FMesh& M, int32 Pad, double Depth, double Tail, FLinearColor Color, bool bSolid = true) const;
	};
	void PaintRivals(FPainter& P, AQuintGame& Game, FVector2D From, FVector2D To);
}
