#include "QuintEffects.h"

#include "QuintStage.h"

namespace QuintUi
{
	static double Since(const AQuintGame* Game, double Delay) { return Game ? Game->Clock - Game->ShownAt - Delay : 100; }

	// ---------------------------------------------------------------- widgets

	TSharedRef<SWidget> Enter(AQuintGame* Game, double Delay, FVector2D From, TSharedRef<SWidget> Inside)
	{
		auto At = [Weak = TWeakObjectPtr<AQuintGame>(Game), Delay] { return Rise(Since(Weak.Get(), Delay) / (Motion.bCalm ? 0.12 : 0.5)); };
		TSharedRef<SBorder> Box = SNew(SBorder).BorderImage(FStyleDefaults::GetNoBrush()).Padding(0).Visibility(EVisibility::SelfHitTestInvisible)
			.ColorAndOpacity_Lambda([At] { return FLinearColor(1, 1, 1, float(At())); })[Inside];
		Box->SetRenderTransform(TAttribute<TOptional<FSlateRenderTransform>>::CreateLambda([At, From]() -> TOptional<FSlateRenderTransform>
		{
			return FSlateRenderTransform(Motion.bCalm ? FVector2D::ZeroVector : From * (1 - At()));
		}));
		return Box;
	}

	TSharedRef<SWidget> Panelled(FMargin Padding, TSharedRef<SWidget> Inside)
	{
		const double Start = FMath::FRand();
		return SNew(SOverlay)
			+ SOverlay::Slot()[SNew(SBorder).BorderImage(PanelBrush()).Padding(Padding)[Inside]]
			+ SOverlay::Slot()[SNew(SQuintPaint).Draw([Start](FPainter& P, FVector2D Size)
			{
				if (Motion.bCalm) return;
				P.Runner(FVector2D(1, 1), Size - 2, 8, Start + Motion.Clock * 0.055, Cyan.CopyWithNewOpacity(0.75f + 0.25f * Motion.Beat), Pink.CopyWithNewOpacity(0.75f + 0.25f * Motion.Beat), 2.5f);
			})];
	}

	TSharedRef<SWidget> Stamp(AQuintGame* Game, double Delay, FVector2D Size, const FSlateBrush* Art, double Float)
	{
		return SNew(SQuintPaint).Size(Size).Draw([Weak = TWeakObjectPtr<AQuintGame>(Game), Delay, Art, Float](FPainter& P, FVector2D Room)
		{
			const double T = Since(Weak.Get(), Delay);
			if (T <= 0) return;
			const double Land = Motion.bCalm ? 1 : Spring(T / 0.7);
			P.Spin(Art, Room / 2 + FVector2D(0, Motion.Wave(1.3) * Float), Room, FLinearColor(1, 1, 1, FMath::Min(1.0, T * 6)), FMath::Lerp(1.7, 1.0, Land) + 0.012 * Motion.Beat, Motion.Wave(0.8) * Float * 0.18);
		});
	}

	TSharedRef<SWidget> CoverArt(AQuintGame* Game, const FSlateBrush* Cover, double Size, const double* ChangedAt)
	{
		return SNew(SQuintPaint).Size(FVector2D(Size, Size)).Draw([Weak = TWeakObjectPtr<AQuintGame>(Game), Cover, ChangedAt](FPainter& P, FVector2D Room)
		{
			static const FSlateRoundedBoxBrush Frame(FLinearColor(0.004f, 0.010f, 0.020f), 6.f, FLinearColor(0.22f, 0.36f, 0.48f), 2.f);
			const double New = Weak.IsValid() ? Weak->Clock - *ChangedAt : 9;
			const double Pop = Motion.bCalm ? 1 : 1 + 0.07 * FMath::Exp(-New * 9) + 0.006 * Motion.Beat;
			P.Spin(&Frame, Room / 2, Room, FLinearColor::White, Pop);
			++P.Layer;
			P.Spin(Cover, Room / 2, Room - 14, FLinearColor::White, Pop);
			++P.Layer;
			if (!Motion.bCalm) P.Runner(FVector2D(1, 1), Room - 2, 5, Motion.Clock * 0.14, Cyan, Pink, 3);
		});
	}

	TSharedRef<SWidget> Counting(AQuintGame* Game, double Delay, int32 Size, FLinearColor Color, TFunction<FString(double)> Show, double Seconds)
	{
		const FSlateFontInfo Face = Font("Bold", Size);
		return SNew(SQuintPaint).Size(FPainter::Measure(Show(1), Face)).Draw([=, Weak = TWeakObjectPtr<AQuintGame>(Game)](FPainter& P, FVector2D Room)
		{
			const double T = Since(Weak.Get(), Delay);
			if (T <= 0) return;
			const double Done = Motion.bCalm ? 1 : Rise(T / Seconds), Landed = T - Seconds;
			const double Kick = Motion.bCalm ? 0 : Landed < 0 ? 0.04 * FMath::Sin(T * 40) : 0.32 * FMath::Exp(-Landed * 7);
			P.Spin(Show(Done), Room / 2, Face, FMath::Lerp(Color, FLinearColor::White, float(FMath::Clamp(Kick * 2, 0.0, 1.0))), 1 + Kick + 0.01 * Motion.Beat, Landed > 0 ? Kick * 12 * FMath::Sin(Landed * 26) : 0);
		});
	}

	TSharedRef<SWidget> Bars(AQuintGame* Game, FVector2D Size, int32 Count)
	{
		return SNew(SQuintPaint).Size(Size).Draw([Weak = TWeakObjectPtr<AQuintGame>(Game), Count](FPainter& P, FVector2D Room)
		{
			if (!Weak.IsValid()) return;
			FMesh M(P);
			const double Step = Room.X / Count;
			for (int32 Bar = 0; Bar < Count; ++Bar)
			{
				const double High = Room.Y * FMath::Max(0.08, double(Weak->Loudness(double(Bar) / Count)));
				const FLinearColor Color = FMath::Lerp(Cyan, Pink, float(Bar) / FMath::Max(1, Count - 1));
				M.Quad(FVector2D(Bar * Step, Room.Y - High), FVector2D((Bar + 0.7) * Step, Room.Y - High), FVector2D((Bar + 0.7) * Step, Room.Y), FVector2D(Bar * Step, Room.Y), Color, Color, Color * 0.5f, Color * 0.5f);
			}
			M.Draw();
		});
	}

	// ---------------------------------------------------------------- backgrounds

	void PaintBackdrop(FPainter& P, FVector2D Size, AQuintGame& Game, const FSlateBrush* Image, float Dim, float Life)
	{
		const double T = Motion.Clock;
		const FLinearColor* Colors = Game.PadColors();
		const FVector2D Middle = Size / 2;
		// The picture breathes and drifts, and leans away from the mouse.
		const FVector2D Mouse = Motion.bCalm ? FVector2D::ZeroVector
			: (P.Geometry.AbsoluteToLocal(FSlateApplication::Get().GetCursorPos()) / FVector2D::Max(Size, FVector2D(1, 1)) - 0.5).ClampAxes(-0.5, 0.5);
		Game.Lean += (Mouse - Game.Lean) * 0.04;
		const double Fit = FMath::Max(Size.X / Image->ImageSize.X, Size.Y / Image->ImageSize.Y);
		const double Zoom = Motion.bCalm ? 1 : 1.055 + 0.018 * FMath::Sin(T * 0.23) + 0.005 * Motion.Beat * Life;
		P.Centered(Image, Middle + (FVector2D(Motion.Wave(0.17) * 0.012, Motion.Wave(0.21, 1) * 0.010) - Game.Lean * 0.022) * Size, FVector2D(Image->ImageSize) * Fit * Zoom);
		++P.Layer;
		P.Fill(FVector2D::ZeroVector, Size, FLinearColor(0, 0.002f, 0.008f, Dim));
		if (Motion.bCalm) return;
		++P.Layer;

		FMesh M(P);
		// Stage lights sweeping from above
		for (int32 Index = 0; Index < 6; ++Index)
		{
			const FLinearColor Color = Colors[Index % Quint::NumPads];
			const double X = Size.X * (Index + 0.5) / 6, Turn = 0.34 * FMath::Sin(T * (0.31 + 0.05 * Index) + Index * 1.9), Long = Size.Y * 1.15;
			const FVector2D From(X, -20), Way(FMath::Sin(Turn), FMath::Cos(Turn)), Side(Way.Y, -Way.X), To = From + Way * Long;
			const FLinearColor Near = Color.CopyWithNewOpacity((0.10f + 0.09f * Motion.Beat) * Life), Far = Color.CopyWithNewOpacity(0);
			const double Wide = Size.X * 0.075;
			// Two halves, so the edges are soft.
			M.Quad(From, From, To, To - Side * Wide, Near, Near, Color.CopyWithNewOpacity(0.02f * Life), Far);
			M.Quad(From, From, To, To + Side * Wide, Near, Near, Color.CopyWithNewOpacity(0.02f * Life), Far);
		}
		// An equaliser standing along the bottom, mirrored around the middle
		constexpr int32 Half = 36;
		const double Step = Size.X / (Half * 2);
		for (int32 Bar = 0; Bar < Half * 2; ++Bar)
		{
			const double Out = FMath::Abs(Bar + 0.5 - Half) / Half;
			const double High = Size.Y * (0.012 + 0.17 * Game.Loudness(Out) * (1 - 0.45 * Out)) * (0.5 + 0.5 * Life);
			const FLinearColor Color = FMath::Lerp(Cyan, Pink, float(Bar) / (Half * 2));
			M.Quad(FVector2D(Bar * Step + 2, Size.Y - High), FVector2D((Bar + 1) * Step - 2, Size.Y - High), FVector2D((Bar + 1) * Step - 2, Size.Y), FVector2D(Bar * Step + 2, Size.Y),
				Color.CopyWithNewOpacity(0.42f * Life), Color.CopyWithNewOpacity(0.42f * Life), Color.CopyWithNewOpacity(0.04f), Color.CopyWithNewOpacity(0.04f));
		}
		M.Draw();
		++P.Layer;
		// Sparks rising in the colours of the pads
		const FSlateBrush* Dot = Game.Art("soft");
		for (int32 Index = 0; Index < 54; ++Index)
		{
			const double Speed = 0.018 + 0.05 * Dice(Index, 1), Depth = 0.4 + Dice(Index, 2);
			const double Way = FMath::Frac(Dice(Index, 3) + T * Speed);
			const FVector2D At((Dice(Index, 4) + 0.02 * FMath::Sin(T * 0.6 + Index)) * Size.X - Game.Lean.X * 60 * Depth, Size.Y * (1.05 - 1.1 * Way) - Game.Lean.Y * 40 * Depth);
			const float Bright = float(FMath::Sin(Way * UE_DOUBLE_PI) * (0.45 + 0.35 * FMath::Sin(T * (1 + 2 * Dice(Index, 5)) + Index * 3)) * (1 + 0.5 * Motion.Beat)) * Life;
			P.Centered(Dot, At, FVector2D(1, 1) * (8 + 22 * Dice(Index, 6)) * Depth, FMath::Lerp(Colors[Index % Quint::NumPads], FLinearColor::White, 0.25f).CopyWithNewOpacity(FMath::Clamp(Bright, 0.f, 1.f)));
		}
	}

	// ---------------------------------------------------------------- changing screens

	void PaintWipe(FPainter& P, FVector2D Size, AQuintGame& Game, int32 Style, bool bBack, double Age)
	{
		if (Age < 0 || Age > CoverTime + RevealTime) return;
		const bool bCovering = Age < CoverTime;
		const double Into = bCovering ? Age / CoverTime : (Age - CoverTime) / RevealTime;
		const FLinearColor* Colors = Game.PadColors();
		const FLinearColor Night(0.002f, 0.005f, 0.012f, 1);
		FMesh M(P);
		if (Style == 1)
		{
			// Stage doors: shut from both sides, then part with light in the gap.
			const double Shut = bCovering ? 1 - FMath::Pow(1 - Into, 3.0) : 1 - Into * Into * (3 - 2 * Into);
			const double Reach = Size.X * 0.56 * Shut, Lean = Size.Y * 0.10;
			for (int32 Side = 0; Side < 2; ++Side)
			{
				auto X = [&](double Value) { return Side ? Size.X - Value : Value; };
				const double Top = Reach + (Side ? -Lean : Lean) - Size.X * 0.06, Low = Reach + (Side ? Lean : -Lean) - Size.X * 0.06;
				M.Quad(FVector2D(X(-300), 0), FVector2D(X(Top), 0), FVector2D(X(Low), Size.Y), FVector2D(X(-300), Size.Y), Night);
				for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
				{
					const double In = 10 + Pad * 26, Thick = 9 - Pad;
					M.Quad(FVector2D(X(Top - In), 0), FVector2D(X(Top - In - Thick), 0), FVector2D(X(Low - In - Thick), Size.Y), FVector2D(X(Low - In), Size.Y), Colors[Pad]);
				}
			}
			M.Draw();
			return;
		}
		if (Style == 2)
		{
			// The lights go out in strips, then a flash.
			constexpr int32 Rows = 10;
			for (int32 Row = 0; Row < Rows; ++Row)
			{
				const double Late = FMath::Abs(Row - Rows / 2 + 0.5) / Rows;
				const double Shut = bCovering ? Rise((Into - Late * 0.5) / 0.7) : 1 - Rise((Into - Late * 0.6) / 0.6);
				const double High = Size.Y / Rows, Y = (Row + 0.5) * High, Half = High * 0.505 * Shut;
				M.Quad(FVector2D(0, Y - Half), FVector2D(Size.X, Y - Half), FVector2D(Size.X, Y + Half), FVector2D(0, Y + Half), Night);
				if (Shut > 0.01 && Shut < 0.99) M.Quad(FVector2D(0, Y - Half), FVector2D(Size.X, Y - Half), FVector2D(Size.X, Y - Half + 3), FVector2D(0, Y - Half + 3), Cyan, Pink, Pink, Cyan);
			}
			M.Draw();
			++P.Layer;
			if (!bCovering) P.Fill(FVector2D::ZeroVector, Size, FLinearColor(0.75f, 0.9f, 1.f, float(0.55 * FMath::Exp(-Into * 7))));
			return;
		}
		// Five slanted lanes sweep across, one per pad.
		const double Lean = Size.Y * 0.22, Wide = (Size.X + Lean) / Quint::NumPads;
		for (int32 Lane = 0; Lane < Quint::NumPads; ++Lane)
		{
			const double Late = (bBack ? Quint::NumPads - 1 - Lane : Lane) * 0.11;
			const double Shut = bCovering ? Rise((Into - Late) / 0.54) : FMath::Clamp((Into - Late) / 0.54, 0.0, 1.0);
			const double Gone = bCovering ? 0 : Shut * Shut * (3 - 2 * Shut), Come = bCovering ? Shut : 1;
			// Each lane fills from its leading edge and empties the same way.
			double From = Lane + (bBack ? 1 - Come : Gone), To = Lane + (bBack ? 1 - Gone : Come);
			if (To - From < 0.002) continue;
			auto At = [&](double Edge, double Y) { return FVector2D(Edge * Wide - Lean * Y, Y * Size.Y); };
			To += 0.004;
			M.Quad(At(From, 0), At(To, 0), At(To, 1), At(From, 1), FMath::Lerp(Night, Colors[Lane], 0.10f), Night, Night, FMath::Lerp(Night, Colors[Lane], 0.10f));
			const double Edge = bCovering == bBack ? From : To, Thin = bCovering == bBack ? 0.035 : -0.035;
			M.Quad(At(Edge, 0), At(Edge + Thin, 0), At(Edge + Thin, 1), At(Edge, 1), Colors[Lane]);
		}
		M.Draw();
	}

	// ---------------------------------------------------------------- the end of a song

	static void Fireworks(FMesh& M, FPainter& P, const FSlateBrush* Dot, const FLinearColor* Colors, double Time, double Span, int32 Count, bool bRich, bool bGold)
	{
		for (int32 Shell = 0; Shell < Count; ++Shell)
		{
			// The last quarter of the show goes up almost together.
			const double Turn = double(Shell) / Count;
			const double Start = Span * (Turn < 0.7 ? Turn * 1.05 : 0.735 + (Turn - 0.7) * 0.35) + 0.15 * Dice(Shell, 1);
			const double Age = Time - Start;
			if (Age < 0 || Age > 2.4) continue;
			const FVector2D Burst(170 + 1580 * Dice(Shell, 2), 130 + 420 * Dice(Shell, 3));
			const FLinearColor Color = bGold && Shell % 3 == 0 ? FLinearColor(1.f, 0.62f, 0.10f) : Colors[int32(Dice(Shell, 4) * 4.99)], Second = Colors[int32(Dice(Shell, 5) * 4.99)];
			constexpr double Climb = 0.5;
			if (Age < Climb)
			{
				const double Up = Rise(Age / Climb);
				const FVector2D From(Burst.X + 60 * (Dice(Shell, 6) - 0.5), 1100), Head = FMath::Lerp(From, Burst, Up);
				M.Streak(FMath::Lerp(From, Burst, FMath::Max(0.0, Up - 0.16)), Head, 6, Color.CopyWithNewOpacity(0), FMath::Lerp(Color, FLinearColor::White, 0.6f));
				continue;
			}
			const double T = Age - Climb;
			P.Centered(Dot, Burst, FVector2D(1, 1) * (240 + 700 * FMath::Min(T * 5, 1.0)), FMath::Lerp(Color, FLinearColor::White, 0.4f).CopyWithNewOpacity(float(0.75 * FMath::Exp(-T * 7))));
			auto Ring = [&](int32 Sparks, double Speed, FLinearColor Tint, int32 Salt)
			{
				auto Reach = [](double At) { return (1 - FMath::Exp(-2.7 * At)) / 2.7; };
				for (int32 Spark = 0; Spark < Sparks; ++Spark)
				{
					const double Angle = UE_DOUBLE_TWO_PI * (Spark + 0.6 * Dice(Spark, Salt)) / Sparks, Push = Speed * (0.72 + 0.4 * Dice(Spark, Salt + 1));
					const FVector2D Way(FMath::Cos(Angle), FMath::Sin(Angle));
					auto At = [&](double When) { return Burst + Way * Push * Reach(When) + FVector2D(0, 95 * When * When); };
					const double Life = 1.15 + 0.6 * Dice(Spark, Salt + 2);
					const float Bright = float(FMath::Clamp((Life - T) / 0.7, 0.0, 1.0) * (T > 0.7 ? 0.7 + 0.3 * FMath::Sin(T * 50 + Spark * 9) : 1));
					if (Bright <= 0) continue;
					M.Streak(At(FMath::Max(0.0, T - 0.13)), At(T), 5.5, Tint.CopyWithNewOpacity(0), FMath::Lerp(Tint, FLinearColor::White, float(0.75 * FMath::Exp(-T * 3))).CopyWithNewOpacity(Bright));
				}
			};
			Ring(bRich ? 46 : 32, bRich ? 900 : 720, Color, Shell * 3 + 20);
			if (bRich) Ring(26, 480, Second, Shell * 3 + 420);
		}
	}

	void PaintFinale(FPainter& P, AQuintGame& Game)
	{
		const AQuintGame::FFinale& F = Game.Finale;
		const double T = Game.Clock - F.At;
		if (T < 0 || T > F.Seconds()) return;
		const int32 Grade = F.Grade();
		const bool bShow = !Motion.bCalm, bExpert = Grade >= 4;
		const FLinearColor* Colors = Game.PadColors();
		const FSlateBrush* Dot = Game.Art("soft");
		P.Opacity = float(FMath::Clamp((F.Seconds() - T) / 0.45, 0.0, 1.0));
		P.Fill(FVector2D(-2000, -2000), FVector2D(6000, 6000), FLinearColor(0, 0.002f, 0.010f, 0.74f));
		++P.Layer;

		// Big moments hit hard enough to shake the picture.
		const double Slam = 0.45, Banner = 1.05, Points = 1.5, Counted = Points + (bExpert ? 1.6 : 1.0);
		double Jolt = 0;
		for (double At : { Slam + 0.12, Banner + 0.12, Counted }) if (T > At) Jolt += FMath::Exp(-(T - At) * 9) * Grade * 3.2;
		const FVector2D Shake = bShow ? FVector2D(FMath::Sin(T * 91), FMath::Cos(T * 77)) * Jolt : FVector2D::ZeroVector;
		const FVector2D Badge = FVector2D(960, 372) + Shake;

		FMesh M(P);
		if (Grade >= 3 && bShow)
		{
			// Rays turning behind the badge; an all-perfect run gets every colour.
			const int32 Rays = bExpert ? 20 : 12;
			const double Open = Rise((T - Slam) / 0.6);
			for (int32 Ray = 0; Ray < Rays; ++Ray)
			{
				const double Angle = UE_DOUBLE_TWO_PI * Ray / Rays + T * (Ray % 2 ? 0.16 : -0.11), Half = 0.07 + 0.03 * FMath::Sin(T * 1.7 + Ray);
				auto Way = [&](double A) { return FVector2D(FMath::Cos(A), FMath::Sin(A)); };
				const FLinearColor Color = F.bPerfect ? Colors[Ray % 5] : Ray % 2 ? Gold : Cyan;
				M.Quad(Badge, Badge + Way(Angle - Half) * 1300 * Open, Badge + Way(Angle) * 1350 * Open, Badge + Way(Angle + Half) * 1300 * Open,
					Color.CopyWithNewOpacity(0.34f + 0.12f * Motion.Beat), Color.CopyWithNewOpacity(0), Color.CopyWithNewOpacity(0.02f), Color.CopyWithNewOpacity(0));
			}
			M.Draw();
			++P.Layer;
		}
		if (bShow && F.bFull)
		{
			static const int32 Shells[] = { 0, 5, 9, 16, 34, 48 };
			Fireworks(M, P, Dot, Colors, T - 0.2, F.Seconds() - 2.0, Shells[Grade], Grade >= 3, F.bPerfect);
			++P.Layer;
			M.Draw();
			++P.Layer;
		}
		if (bExpert && bShow)
		{
			for (int32 Bit = 0; Bit < 150; ++Bit)
			{
				const double Fall = T - 1.0 - 2.2 * Dice(Bit, 30), Speed = 190 + 190 * Dice(Bit, 31);
				if (Fall < 0) continue;
				const FVector2D At(1920 * Dice(Bit, 32) + 50 * FMath::Sin(Fall * 2.4 + Bit), -30 + Fall * Speed);
				const double Turn = Fall * (3 + 5 * Dice(Bit, 33)) + Bit, Thin = 4 + 7 * FMath::Abs(FMath::Cos(Fall * 5 + Bit));
				const FVector2D Long(FMath::Cos(Turn) * 9, FMath::Sin(Turn) * 9), Side(-FMath::Sin(Turn) * Thin / 2, FMath::Cos(Turn) * Thin / 2);
				M.Quad(At - Long - Side, At + Long - Side, At + Long + Side, At - Long + Side, Bit % 4 ? Colors[Bit % 5] : Gold);
			}
			M.Draw();
			++P.Layer;
		}

		auto Ring = [&](double Start, FVector2D Middle, double Reach, FLinearColor Color)
		{
			const double Age = (T - Start) / 0.7;
			if (Age <= 0 || Age >= 1 || !bShow) return;
			const double Outer = Reach * Rise(Age), Inner = Outer - 26 * (1 - Age);
			for (int32 Part = 0; Part < 48; ++Part)
			{
				const double A = UE_DOUBLE_TWO_PI * Part / 48, B = UE_DOUBLE_TWO_PI * (Part + 1) / 48;
				const FVector2D Wa(FMath::Cos(A), FMath::Sin(A)), Wb(FMath::Cos(B), FMath::Sin(B));
				M.Quad(Middle + Wa * Inner, Middle + Wa * Outer, Middle + Wb * Outer, Middle + Wb * Inner, Color.CopyWithNewOpacity(float(1 - Age)));
			}
		};
		Ring(Slam + 0.1, Badge, 420 + 130 * Grade, F.bFull ? Gold : Cyan);
		if (Grade >= 2) Ring(Banner + 0.1, FVector2D(960, 660), 500 + 130 * Grade, Pink);
		if (bExpert) Ring(Counted, FVector2D(960, 832), 1300, Gold);
		M.Draw();
		++P.Layer;

		static const TCHAR* const Clean[] = { TEXT("CLEAN RUN"), TEXT("NOT ONE MISS"), TEXT("OUTSTANDING"), TEXT("LEGENDARY") };
		static const TCHAR* const Perfect[] = { TEXT("PITCH PERFECT"), TEXT("PITCH PERFECT"), TEXT("VIRTUOSO"), TEXT("UNTOUCHABLE") };
		const FString Headline = F.bPerfect ? Perfect[F.Level] : F.bFull ? Clean[F.Level] : TEXT("SONG CLEAR");
		const FLinearColor Bright = F.bPerfect ? FMath::Lerp(Gold, Pink, float(0.5 + 0.5 * FMath::Sin(T * 3))) : bExpert ? Gold : F.bFull ? FMath::Lerp(Cyan, Mint, 0.4f) : Ink;
		const double Title = bShow ? Spring(T / 0.7) : 1;
		P.Spin(Headline, FVector2D(960, 88) + Shake * 0.6, Font("Bold", 46 + 7 * Grade, 260), FMath::Lerp(Bright, FLinearColor::White, 0.35f), Title * (1 + 0.02 * Motion.Beat));

		if (T > Slam)
		{
			const double In = FMath::Clamp((T - Slam) / 0.16, 0.0, 1.0), After = FMath::Max(0.0, T - Slam - 0.16);
			const double Scale = !bShow ? 1 : FMath::Lerp(3.6, 1.0, In * In) + 0.10 * FMath::Exp(-After * 8) * FMath::Sin(After * 30) + 0.02 * Motion.Beat;
			P.Centered(Dot, Badge, FVector2D(1, 1) * (620 + 90 * Grade), (F.bFull ? Gold : Cyan).CopyWithNewOpacity(float(0.30 * In)));
			++P.Layer;
			P.Spin(Game.Art(*(TEXT("rank_") + F.Rank.ToLower().Replace(TEXT("+"), TEXT("plus")))), Badge, FVector2D(376, 416), FLinearColor(1, 1, 1, float(In)), Scale, bShow ? (1 - In) * -24 + Motion.Wave(1.1) * 1.5 : 0);
			++P.Layer;
		}
		if (F.bFull && T > Banner)
		{
			const double In = bShow ? Spring((T - Banner) / 0.8) : 1;
			const FVector2D Size = F.bPerfect ? FVector2D(860, 225) : FVector2D(860, 184);
			P.Spin(Game.Art(F.bPerfect ? "banner_ap" : "banner_fc"), FVector2D(960, 664) + Shake, Size, FLinearColor::White, FMath::Max(0.01, In) * (1 + 0.015 * Motion.Beat));
			++P.Layer;
		}
		if (T > Points)
		{
			const double Count = bShow ? Rise((T - Points) / (Counted - Points)) : 1, After = T - Counted;
			const FString Digits = FString::FromInt(FMath::RoundToInt32(F.Score * Count));
			const double Kick = After > 0 && bShow ? 0.22 * FMath::Exp(-After * 6) : 0, High = 112 * (1 + Kick);
			const double Wide = High * 0.80, Y = F.bFull ? 832 : 730;
			for (int32 Index = 0; Index < Digits.Len(); ++Index)
			{
				const double Hop = bShow && After < 0 ? 5 * FMath::Sin(T * 34 + Index * 1.7) : 0;
				P.Centered(Game.Art(*FString::Printf(TEXT("digit_%c"), Digits[Index])), FVector2D(960 + (Index - (Digits.Len() - 1) / 2.0) * Wide, Y + Hop) + Shake, FVector2D(High * 192 / 210, High));
			}
			if (After > 0)
			{
				P.Spin(Game.BestLine(), FVector2D(960, Y + 104), Font("Bold", 24, 60), Game.bNewBest ? Mint : Ink, bShow ? FMath::Max(0.01, Spring(After / 0.6)) : 1);
			}
		}
		P.Label(FString::Printf(TEXT("%s   /   %s"), *F.Song.ToUpper().Left(40), Quint::LevelNames[F.Level]), FVector2D(960, 1010), Font("Bold", 17, 120), Soft * 1.5f, 0.5f);
		if (T > 1) P.Label(TEXT("ANY KEY TO CONTINUE"), FVector2D(960, 1044), Font("Regular", 11, 100), Soft, 0.5f);
	}

	// ---------------------------------------------------------------- small highways

	FVector2D FLanes::Point(double Edge, double Depth) const
	{
		const double Up = 2.7 * Depth / (1 + 1.7 * Depth);
		return At + FVector2D(Size.X / 2 + (Edge - Quint::LevelLanes[Level] / 2.0) / 5 * Size.X * FMath::Lerp(1.0, 0.42, Up), Size.Y * (1 - Up));
	}

	void FLanes::Track(FMesh& M, const FLinearColor* Colors) const
	{
		const FLinearColor Near(0.004f, 0.008f, 0.016f, 0.94f), Far(0.006f, 0.012f, 0.026f, 0.80f);
		const int32 Lanes = Quint::LevelLanes[Level];
		M.Quad(Point(0, 1), Point(Lanes, 1), Point(Lanes, -0.07), Point(0, -0.07), Far, Far, Near, Near);
		for (int32 Lane = 0; Lane < Lanes; ++Lane)
		{
			constexpr float Bright = 0.55f;
			const int32 Pad = Quint::PadForLane(Level, Lane);
			M.Quad(Point(Lane + 0.48, 1), Point(Lane + 0.52, 1), Point(Lane + 0.53, 0), Point(Lane + 0.47, 0), Colors[Pad].CopyWithNewOpacity(Bright * 0.4f), Colors[Pad].CopyWithNewOpacity(Bright * 0.4f), Colors[Pad].CopyWithNewOpacity(Bright), Colors[Pad].CopyWithNewOpacity(Bright));
		}
		for (double Edge : { 0.0, double(Lanes) })
		{
			const double In = Edge ? -0.06 : 0.06;
			const FLinearColor Rail = Edge ? Pink : Cyan;
			M.Quad(Point(Edge, 1), Point(Edge + In, 1), Point(Edge + In, -0.07), Point(Edge, -0.07), Rail.CopyWithNewOpacity(0.3f), Rail.CopyWithNewOpacity(0.3f), Rail, Rail);
		}
	}

	void FLanes::Note(FMesh& M, int32 Pad, double Depth, double Tail, FLinearColor Color, bool bSolid) const
	{
		const int32 Lane = Quint::LaneForPad(Level, Pad);
		if (Tail > Depth)
		{
			const double From = FMath::Clamp(Depth, 0.0, 1.0), To = FMath::Clamp(Tail, 0.0, 1.0);
			M.Quad(Point(Lane + 0.36, To), Point(Lane + 0.64, To), Point(Lane + 0.64, From), Point(Lane + 0.36, From), Color.CopyWithNewOpacity(0.6f));
		}
		if (Depth > 1 || Depth < -0.07) return;
		const double Back = Depth + 0.045 * (1 + Depth);
		M.Quad(Point(Lane + 0.13, Back), Point(Lane + 0.87, Back), Point(Lane + 0.89, Depth - 0.015), Point(Lane + 0.11, Depth - 0.015), Color);
		if (bSolid) M.Quad(Point(Lane + 0.27, Back - 0.012), Point(Lane + 0.73, Back - 0.012), Point(Lane + 0.74, Depth + 0.004), Point(Lane + 0.26, Depth + 0.004), FMath::Lerp(Color, FLinearColor::White, 0.72f));
	}

	void PaintRivals(FPainter& P, AQuintGame& Game, FVector2D From, FVector2D To)
	{
		const int32 Count = Game.Rivals.Num();
		if (!Count) return;
		// Fewer players get bigger cards.
		const int32 Columns = Count <= 2 ? 1 : Count <= 4 ? 2 : 3, Lines = FMath::DivideAndRoundUp(Count, Columns);
		constexpr double Gap = 10;
		const double Wide = Count == 1 ? 330 : Count == 2 ? 306 : Columns == 2 ? 236 : 164;
		const double High = FMath::Min((To.Y - From.Y - Gap * (Lines - 1)) / Lines, Wide * 1.34);
		const bool bSmall = Wide < 200;
		const FQuintParty& Party = *Game.Party;
		const bool bBattle = Party.Room.Mode == EQuintMode::Battle;
		const uint64 Target = bBattle && !Game.bWatching ? Party.Target() : 0;
		const FLinearColor* Colors = Game.PadColors();
		static const FSlateRoundedBoxBrush Card(FLinearColor(0.002f, 0.005f, 0.012f, 0.86f), 9.f, FLinearColor(0.03f, 0.30f, 0.42f, 0.8f), 1.5f);
		static const FSlateRoundedBoxBrush Aimed(FLinearColor(0.07f, 0.003f, 0.014f, 0.90f), 9.f, FLinearColor(1.f, 0.08f, 0.25f), 2.5f);

		TArray<FQuintStanding> Order = Party.Ranking();
		for (int32 Index = 0; Index < Count; ++Index)
		{
			const AQuintGame::FRival& Rival = Game.Rivals[Index];
			const FQuintStanding* Player = Order.FindByPredicate([&](const FQuintStanding& S) { return S.Id == Rival.Id; });
			if (!Player) continue;
			const FQuintRun& Run = Rival.Run;
			const int32 Column = Index % Columns, Line = Index / Columns;
			const FVector2D At(To.X - (Columns - Column) * Wide - (Columns - 1 - Column) * Gap, From.Y + Line * (High + Gap)), Size(Wide, High);
			const double Wrong = Game.Clock - Rival.WrongAt;
			const FVector2D Jolt = Wrong < 0.3 && !Motion.bCalm ? FVector2D(FMath::Sin(Wrong * 70) * 5 * (1 - Wrong / 0.3), 0) : FVector2D::ZeroVector;
			const FVector2D Corner = At + Jolt;
			P.Box(Player->Id == Target ? &Aimed : &Card, Corner, Size);
			++P.Layer;
			if (Party.IsSpeaking(Rival.Id)) P.Fill(Corner + FVector2D(3, 8), FVector2D(4, 24), Mint);

			const double Head = bSmall ? 28 : 38, Foot = bSmall ? 34 : 48;
			const FLinearColor Text = Player->bLeft ? Soft : Ink;
			P.Name(TEXT(""), Player->Name, TEXT(""), Corner + FVector2D(12, bSmall ? 6 : 8), bSmall ? 11 : 15, Text, 0, bSmall ? 11 : 16);
			static const TCHAR* const Places[] = { TEXT("1ST"), TEXT("2ND"), TEXT("3RD"), TEXT("4TH"), TEXT("5TH"), TEXT("6TH"), TEXT("7TH"), TEXT("8TH") };
			if (Party.Room.Mode != EQuintMode::Coop && !Player->bLeft) P.Label(Places[FMath::Clamp(Player->Place - 1, 0, 7)], Corner + FVector2D(Wide - 10, bSmall ? 7 : 11), Font("Bold", bSmall ? 9 : 12), Player->Place == 1 ? Gold : Soft * 1.4f, 1);

			FLanes Lanes{ Corner + FVector2D(Wide * 0.07, Head), FVector2D(Wide * 0.86, (High - Head - Foot) * 0.84) };
			Lanes.Level = Run.Level;
			FMesh M(P);
			Lanes.Track(M, Colors);
			const bool bPlaying = !Player->Live.bDone && !Player->bLeft;
			if (bPlaying)
			{
				constexpr double Ahead = 1.35;
				const bool bDark = Run.ActiveEffect(EQuintPower::Blackout, Rival.Time) != nullptr;
				int32 Last = FMath::Max(0, Run.FirstPending - 30);
				while (Last < Run.Notes.Num() && Run.Notes[Last].Time < Rival.Time + Ahead) ++Last;
				// Far notes first, so near ones cover them.
				for (int32 Note = Last - 1; Note >= FMath::Max(0, Run.FirstPending - 30); --Note)
				{
					const FQuintRun::FNote& N = Run.Notes[Note];
					if (N.State == FQuintRun::ENote::Hit || N.Time + N.Duration < Rival.Time - 0.12) continue;
					const bool bHeld = N.State == FQuintRun::ENote::Holding, bMissed = N.State == FQuintRun::ENote::Missed;
					const double Depth = bHeld ? 0 : (N.Time - Rival.Time) / Ahead, Tail = N.Duration > 0 ? (N.Time + N.Duration - Rival.Time) / Ahead : -1;
					if (bDark && Depth > 0.4) continue;
					Lanes.Note(M, N.Pad, Depth, Tail, bMissed ? FLinearColor(0.10f, 0.11f, 0.14f) : Run.IsPowered(N) ? FLinearColor(1.f, 0.6f, 0.08f) : Colors[N.Pad], !bMissed);
				}
				for (int32 Lane = 0; Lane < Quint::LevelLanes[Run.Level]; ++Lane)
				{
					const int32 Pad = Quint::PadForLane(Run.Level, Lane);
					// What the pads do is the answer to "are they hitting it": light for a hit, red for a mistake.
					const double Age = Game.Clock - Rival.Pads[Pad].At;
					const bool bHit = Rival.Pads[Pad].Event.IsHit();
					const float Flash = Age < 0.32 ? float(1 - Age / 0.32) : 0;
					const bool bBroken = Run.BrokenString(Pad, Rival.Time) != nullptr;
					FLinearColor Rim = bBroken ? FLinearColor(1.f, 0.03f, 0.1f) : Colors[Pad] * (Run.Pressed[Pad] ? 1.f : 0.55f);
					Rim = FMath::Lerp(Rim, bHit ? FLinearColor::White : FLinearColor(1.f, 0.02f, 0.05f), Flash);
					Rim.A = 1;
					const double Far = 0.055, Close = -0.055;
					M.Quad(Lanes.Point(Lane + 0.07, Far), Lanes.Point(Lane + 0.93, Far), Lanes.Point(Lane + 0.95, Close), Lanes.Point(Lane + 0.05, Close), Rim);
					M.Quad(Lanes.Point(Lane + 0.2, Far - 0.02), Lanes.Point(Lane + 0.8, Far - 0.02), Lanes.Point(Lane + 0.81, Close + 0.02), Lanes.Point(Lane + 0.19, Close + 0.02),
						FMath::Lerp(FLinearColor(0.004f, 0.006f, 0.012f), Rim, Run.Pressed[Pad] || Flash > 0 ? 0.35f + 0.65f * Flash : 0.05f).CopyWithNewOpacity(1));
					if (Flash > 0)
					{
						const FLinearColor Beam = (bHit ? Colors[Pad] : FLinearColor(1.f, 0.02f, 0.05f)).CopyWithNewOpacity(Flash * 0.8f);
						M.Quad(Lanes.Point(Lane + 0.2, 0.5), Lanes.Point(Lane + 0.8, 0.5), Lanes.Point(Lane + 0.9, 0), Lanes.Point(Lane + 0.1, 0), Beam.CopyWithNewOpacity(0), Beam.CopyWithNewOpacity(0), Beam, Beam);
					}
				}
			}
			M.Draw();
			++P.Layer;
			const FVector2D Centre = Lanes.At + Lanes.Size / 2;
			if (!bPlaying) P.Label(Player->bLeft ? TEXT("LEFT") : TEXT("FINISHED"), Centre - FVector2D(0, 14), Font("Bold", bSmall ? 13 : 18, 80), Player->bLeft ? Soft : Mint, 0.5f);
			else
			{
				const double Age = Game.Clock - Rival.JudgedAt;
				if (Age < 0.5)
				{
					static const TCHAR* const Words[] = { TEXT("PERFECT"), TEXT("GREAT"), TEXT("GOOD"), TEXT("MISS"), TEXT("MISS"), TEXT("MISS") };
					const int32 Kind = FMath::Min(int32(Rival.Judged), 5);
					const FLinearColor Tint = Kind == 0 ? Cyan : Kind == 1 ? Mint : Kind == 2 ? Gold : FLinearColor(1.f, 0.06f, 0.12f);
					P.Spin(Words[Kind], FVector2D(Centre.X, Lanes.At.Y + Lanes.Size.Y * 0.66), Font("Bold", bSmall ? 11 : 17, 60), FMath::Lerp(Tint, FLinearColor::White, 0.3f).CopyWithNewOpacity(float(FMath::Min(1.0, (0.5 - Age) * 5))), 1 + (Motion.bCalm ? 0 : 0.35 * FMath::Exp(-Age * 18)));
				}
				// What somebody's ability is doing to them
				double Y = Lanes.At.Y + 2;
				for (const FQuintEffect& Effect : Run.Effects)
				{
					if (Rival.Time < Effect.Start || Rival.Time >= Effect.End || Y > Centre.Y) continue;
					const FQuintPowerInfo& Info = Quint::Powers[int32(Effect.Kind)];
					P.Label(FString::Printf(TEXT("%s %d"), Info.Name, FMath::CeilToInt32(Effect.End - Rival.Time)), FVector2D(Centre.X, Y), Font("Bold", bSmall ? 8 : 11, 40), Info.bSelf ? Mint : FLinearColor(1.f, 0.16f, 0.32f), 0.5f);
					Y += bSmall ? 13 : 18;
				}
			}

			const double Base = Corner.Y + High - Foot;
			P.Label(FString::FormatAsNumber(Player->Live.Score), FVector2D(Corner.X + Wide - 10, Base + (bSmall ? 6 : 8)), Font("Bold", bSmall ? 14 : 21), Player->bLeft ? Soft : FLinearColor::White, 1);
			const double Lift = bPlaying && !Motion.bCalm ? 0.3 * FMath::Exp(-(Game.Clock - Rival.JudgedAt) * 10) * (Rival.Judged < EQuintJudgment::Miss) : 0;
			P.Spin(FString::Printf(TEXT("%dx"), Player->Live.Multiplier), FVector2D(Corner.X + (bSmall ? 21 : 28), Base + (bSmall ? 15 : 23)), Font("Bold", bSmall ? 12 : 18), Player->Live.Multiplier >= 4 ? Gold : Ink, 1 + Lift * 0.5);
			if (!bSmall) P.Spin(FString::FromInt(Player->Live.Streak), FVector2D(Corner.X + 74, Base + 23), Font("Bold", 14), Soft * 1.6f, 1 + Lift);
			if (bBattle && bPlaying)
			{
				for (int32 Slot = 0; Slot < Quint::PowerSlots; ++Slot) P.Fill(FVector2D(Corner.X + 12 + Slot * 13, Corner.Y + High - (bSmall ? 9 : 11)), FVector2D(10, 5), Slot < Player->Live.Stored ? Gold : FLinearColor(0.05f, 0.07f, 0.1f));
				if (Player->Live.bShield) P.Label(TEXT("SHIELD"), FVector2D(Corner.X + 56, Corner.Y + High - (bSmall ? 15 : 18)), Font("Bold", bSmall ? 7 : 9), Mint);
			}
			++P.Layer;
		}
	}
}
