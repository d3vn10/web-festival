#pragma once

#include "Components/SynthComponent.h"
#include "QuintVoice.generated.h"

/** Mixes the voices of the other players in the room. */
UCLASS()
class UQuintVoice : public USynthComponent
{
	GENERATED_BODY()

public:
	/** Queues 16-bit mono speech from one player. */
	void Hear(uint64 Speaker, const TArray<int16>& Samples, int32 SampleRate);
	void SetLevel(float Volume);
	/** Loudest sample since the last call, before the volume setting. For tests. */
	float TakePeak();

protected:
	virtual bool Init(int32& SampleRate) override;
	virtual int32 OnGenerateAudio(float* OutAudio, int32 NumSamples) override;

private:
	struct FSpeaker
	{
		TArray<float> Queue;
		double At = 0, Step = 1; // read position in Queue, and how far one output sample moves it
		bool bPlaying = false;
	};
	FCriticalSection Lock;
	TMap<uint64, FSpeaker> Speakers;
	float Level = 1, Peak = 0;
	int32 Rate = 48000;
	bool bStarted = false;
};
