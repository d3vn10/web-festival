#include "QuintMusic.h"

/** Render-to-ear delay of the mixer: the block being heard was rendered about this long ago. Players fine-tune with Audio Offset. */
static constexpr double OutputLatency = 0.035;

bool UQuintMusic::Init(int32& SampleRate)
{
	NumChannels = 2;
	Rate = SampleRate;
	return true;
}

void UQuintMusic::Play(TSharedPtr<const FQuintPcm> InPcm, double Time)
{
	{
		FScopeLock Scope(&Lock);
		Pcm = InPcm;
		Head = Time + OutputLatency; // what is rendered now is heard this much later
		StampAt = 0;
		DipAt = 1e9;
		Gain = 0;
		bPlaying = true;
		bPaused = false;
	}
	Clock = Time;
	if (!bStarted)
	{
		bStarted = true;
		Start();
	}
}

void UQuintMusic::Halt()
{
	FScopeLock Scope(&Lock);
	bPlaying = false;
	Pcm.Reset();
}

void UQuintMusic::SetPaused(bool bInPaused)
{
	FScopeLock Scope(&Lock);
	if (bPaused == bInPaused) return;
	bPaused = bInPaused;
	StampAt = 0;
	// Resume from what was last heard, not from what had been rendered ahead.
	if (!bPaused) Head = Clock;
}

void UQuintMusic::SetLevel(float Volume)
{
	FScopeLock Scope(&Lock);
	Target = Volume;
}

void UQuintMusic::Dip()
{
	FScopeLock Scope(&Lock);
	DipAt = 0;
}

int32 UQuintMusic::OnGenerateAudio(float* OutAudio, int32 NumSamples)
{
	FScopeLock Scope(&Lock);
	const int32 Frames = NumSamples / 2;
	FMemory::Memzero(OutAudio, NumSamples * sizeof(float));
	if (!bPlaying || bPaused) return NumSamples;
	StampHead = Head;
	StampAt = FPlatformTime::Seconds();
	const double Step = 1.0 / Rate;
	const float* In = Pcm ? Pcm->Samples.GetData() : nullptr;
	const int64 Count = Pcm ? Pcm->Frames() : 0;
	for (int32 Frame = 0; Frame < Frames; ++Frame, Head += Step)
	{
		Gain += (Target - Gain) * 0.002f;
		// Same envelope as the browser game: down in 14 ms, held to 105 ms, back by 190 ms.
		double Duck = 1;
		if (DipAt < 0.19)
		{
			Duck = DipAt < 0.014 ? FMath::Lerp(1.0, 0.025, DipAt / 0.014) : DipAt < 0.105 ? 0.025 : FMath::Lerp(0.025, 1.0, (DipAt - 0.105) / 0.085);
			DipAt += Step;
		}
		const double Position = In ? (Head - Pcm->StartTime) * Pcm->SampleRate : -1;
		const int64 At = int64(FMath::FloorToDouble(Position));
		if (At < 1 || At + 2 >= Count) continue;
		const float T = float(Position - At);
		for (int32 Channel = 0; Channel < 2; ++Channel)
		{
			const float* S = In + At * 2 + Channel;
			const float A = S[-2], B = S[0], C = S[2], D = S[4]; // Catmull-Rom between B and C
			const float Value = B + 0.5f * T * (C - A + T * (2 * A - 5 * B + 4 * C - D + T * (3 * (B - C) + D - A)));
			OutAudio[Frame * 2 + Channel] = Value * Gain * float(Duck);
		}
	}
	return NumSamples;
}

void UQuintMusic::UpdateClock(double DeltaSeconds)
{
	FScopeLock Scope(&Lock);
	if (!bPlaying || bPaused) return;
	Clock += DeltaSeconds;
	// Blocks are rendered in bursts, so run on the frame clock and ease towards the audio device.
	// Without a device the frame clock simply carries on.
	const double Now = FPlatformTime::Seconds();
	if (StampAt <= 0 || Now - StampAt > 0.5) return;
	const double Error = StampHead + (Now - StampAt) - OutputLatency - Clock;
	Clock += FMath::Abs(Error) > 0.08 ? Error : Error * FMath::Min(1.0, DeltaSeconds * 3);
}

float UQuintMusic::MonoAt(double Time) const
{
	const int64 At = int64((Time - Pcm->StartTime) * Pcm->SampleRate);
	return At >= 0 && At < Pcm->Frames() ? (Pcm->Samples[At * 2] + Pcm->Samples[At * 2 + 1]) * 0.5f : 0;
}

void UQuintMusic::GetSpectrum(TArray<float>& Out) const
{
	FScopeLock Scope(&Lock);
	if (!Pcm || !bPlaying || bPaused)
	{
		for (float& Band : Out) Band = 0;
		return;
	}
	// One Goertzel filter per band over a short window is all the visuals need.
	constexpr int32 Window = 1024;
	constexpr double WindowRate = 22050;
	float Block[Window];
	for (int32 Index = 0; Index < Window; ++Index)
	{
		const float Hann = 0.5f - 0.5f * FMath::Cos(UE_TWO_PI * Index / Window);
		Block[Index] = MonoAt(Clock + (Index - Window) / WindowRate) * Hann;
	}
	for (int32 Band = 0; Band < Out.Num(); ++Band)
	{
		const double Frequency = 50 * FMath::Pow(8000.0 / 50, double(Band) / FMath::Max(1, Out.Num() - 1));
		const double Coefficient = 2 * FMath::Cos(UE_DOUBLE_TWO_PI * Frequency / WindowRate);
		double S1 = 0, S2 = 0;
		for (float Sample : Block)
		{
			const double S0 = Sample + Coefficient * S1 - S2;
			S2 = S1;
			S1 = S0;
		}
		const double Magnitude = FMath::Sqrt(FMath::Max(0.0, S1 * S1 + S2 * S2 - Coefficient * S1 * S2)) / (Window * 0.25);
		const double Decibels = 20 * FMath::LogX(10.0, Magnitude + 1e-6) + Band * 14.0 / Out.Num();
		Out[Band] = float(FMath::Clamp((Decibels + 52) / 44, 0.0, 1.0));
	}
}

void UQuintMusic::GetWave(TArray<float>& Out) const
{
	FScopeLock Scope(&Lock);
	for (int32 Index = 0; Index < Out.Num(); ++Index)
	{
		float Peak = 0;
		for (int32 Sub = 0; Pcm && bPlaying && !bPaused && Sub < 12; ++Sub)
		{
			Peak = FMath::Max(Peak, FMath::Abs(MonoAt(Clock + (Index * 12 + Sub) / 22050.0)));
		}
		Out[Index] = FMath::Min(1.f, Peak * 1.15f);
	}
}
