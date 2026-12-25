#include "QuintVoice.h"

/** Speech waits this long before it plays, so uneven packets do not leave gaps, and is cut when it falls this far behind. */
static constexpr double Cushion = 0.08, MaxDelay = 0.5;

bool UQuintVoice::Init(int32& SampleRate)
{
	NumChannels = 1;
	Rate = SampleRate;
	return true;
}

void UQuintVoice::SetLevel(float Volume)
{
	FScopeLock Scope(&Lock);
	Level = Volume;
}

float UQuintVoice::TakePeak()
{
	FScopeLock Scope(&Lock);
	const float Taken = Peak;
	Peak = 0;
	return Taken;
}

void UQuintVoice::Hear(uint64 Speaker, const TArray<int16>& Samples, int32 SampleRate)
{
	{
		FScopeLock Scope(&Lock);
		FSpeaker& Voice = Speakers.FindOrAdd(Speaker);
		Voice.Step = double(SampleRate) / Rate;
		Voice.Queue.RemoveAt(0, FMath::Min(int32(Voice.At), Voice.Queue.Num()));
		Voice.At = FMath::Frac(Voice.At);
		for (int16 Sample : Samples) Voice.Queue.Add(Sample / 32768.f);
		const int32 Extra = Voice.Queue.Num() - int32(MaxDelay * SampleRate);
		if (Extra > 0) Voice.Queue.RemoveAt(0, Extra);
	}
	if (!bStarted)
	{
		bStarted = true;
		Start();
	}
}

int32 UQuintVoice::OnGenerateAudio(float* OutAudio, int32 NumSamples)
{
	FScopeLock Scope(&Lock);
	FMemory::Memzero(OutAudio, NumSamples * sizeof(float));
	for (auto& Pair : Speakers)
	{
		FSpeaker& Voice = Pair.Value;
		if (!Voice.bPlaying && Voice.Queue.Num() - Voice.At < Cushion * Voice.Step * Rate) continue;
		Voice.bPlaying = true;
		for (int32 Index = 0; Index < NumSamples; ++Index, Voice.At += Voice.Step)
		{
			const int32 At = int32(Voice.At);
			if (At + 1 >= Voice.Queue.Num()) { Voice.bPlaying = false; break; }
			OutAudio[Index] += FMath::Lerp(Voice.Queue[At], Voice.Queue[At + 1], float(Voice.At - At));
		}
	}
	for (int32 Index = 0; Index < NumSamples; ++Index)
	{
		Peak = FMath::Max(Peak, FMath::Abs(OutAudio[Index]));
		OutAudio[Index] = FMath::Clamp(OutAudio[Index] * Level, -1.f, 1.f);
	}
	return NumSamples;
}
