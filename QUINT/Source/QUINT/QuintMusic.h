#pragma once

#include "Components/SynthComponent.h"
#include "QuintSong.h"
#include "QuintMusic.generated.h"

/** Plays decoded songs sample-accurately and owns the clock everything else follows. */
UCLASS()
class UQuintMusic : public USynthComponent
{
	GENERATED_BODY()

public:
	/** Starts Pcm so that Time (which may be negative for a count-in) is what is heard now. */
	void Play(TSharedPtr<const FQuintPcm> InPcm, double Time);
	void Halt();
	void SetPaused(bool bInPaused);
	void SetLevel(float Volume);
	/** The short drop-out that punishes a missed note. */
	void Dip();

	/** Call once per frame before reading GetTime. */
	void UpdateClock(double DeltaSeconds);
	/** Song time currently leaving the speakers. */
	double GetTime() const { return Clock; }
	/** Loudness of Out.Num() log-spaced bands, 0..1, at the current time. */
	void GetSpectrum(TArray<float>& Out) const;
	/** Mono waveform peaks around the current time, 0..1. */
	void GetWave(TArray<float>& Out) const;

protected:
	virtual bool Init(int32& SampleRate) override;
	virtual int32 OnGenerateAudio(float* OutAudio, int32 NumSamples) override;

private:
	float MonoAt(double Time) const;

	mutable FCriticalSection Lock;
	TSharedPtr<const FQuintPcm> Pcm;
	double Head = 0; // song time of the next sample to render
	double StampHead = 0, StampAt = 0; // song time at the start of the last rendered block, and when it was rendered
	double DipAt = 1e9; // seconds since the last miss
	bool bPlaying = false, bPaused = false;
	float Target = 0.8f, Gain = 0;
	int32 Rate = 48000;

	double Clock = 0;
	bool bStarted = false;
};
