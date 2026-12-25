#pragma once

#include "GameFramework/Actor.h"
#include "QuintRun.h"
#include "QuintStage.generated.h"

class UCameraComponent;
class UInstancedStaticMeshComponent;
class UMaterialInstanceDynamic;
class UMaterialParameterCollectionInstance;
class UQuintMusic;
class UQuintSave;
class USpotLightComponent;
class UTextRenderComponent;
class UWidgetComponent;

/** The 3D set: console, highway, notes and effects, plus the studio and rooftop around them. */
UCLASS()
class AQuintStage : public AActor
{
	GENERATED_BODY()

public:
	AQuintStage();

	void Build(TSharedRef<SWidget> ScoreScreen);
	/** Applies the player's stage, track shape and colours, and the lanes and key labels of a difficulty. */
	void Configure(const UQuintSave& Save, int32 Level);
	void StartRun();
	void HandleEvent(const FQuintEvent& Event);
	/** Run is null outside a round. Energy settles towards the current multiplier. */
	void Present(const FQuintRun* Run, double Time, double Beat, const UQuintMusic& Music, float DeltaSeconds);

	const TArray<float>& Spectrum() const { return Bands; }
	static FLinearColor NeutralColor() { return FLinearColor(0.32f, 0.34f, 0.42f); }

private:
	struct FPad
	{
		UMaterialInstanceDynamic* Rim = nullptr;
		UMaterialInstanceDynamic* Line = nullptr;
		UMaterialInstanceDynamic* Note = nullptr;
		UMaterialInstanceDynamic* Core = nullptr;
		UMaterialInstanceDynamic* Hold = nullptr;
		UMaterialInstanceDynamic* HoldLive = nullptr;
		UMaterialInstanceDynamic* Beam = nullptr;
		UMaterialInstanceDynamic* Burst = nullptr;
		UMaterialInstanceDynamic* Shock = nullptr;
		UMaterialInstanceDynamic* Spark = nullptr;
		FLinearColor Color;
		UStaticMeshComponent* Body = nullptr;
		UStaticMeshComponent* RimMesh = nullptr;
		UStaticMeshComponent* ShockMesh = nullptr;
		UStaticMeshComponent* BurstMesh = nullptr;
		UStaticMeshComponent* BeamMesh = nullptr;
		UInstancedStaticMeshComponent* Sparks = nullptr;
		UTextRenderComponent* Label = nullptr;
		UStaticMeshComponent* LineMesh = nullptr;
		double Y = 0;
		float Hit = 0, Wrong = 0, Age = 1;
	};
	struct FNoteVisual
	{
		UStaticMeshComponent* Body = nullptr;
		UStaticMeshComponent* Rim = nullptr;
		UStaticMeshComponent* Core = nullptr;
		UStaticMeshComponent* Tail = nullptr;
		UStaticMeshComponent* Hold = nullptr;
		int32 Index = INDEX_NONE, Pad = INDEX_NONE;
		double Y = 0;
		bool bPowered = false;
		void Hide();
	};
	struct FSpark { FVector Position, Velocity; float Life = 0; int32 Pad = 0; };
	struct FCone { USpotLightComponent* Light = nullptr; UMaterialInstanceDynamic* Beam = nullptr; float Intensity = 0, Glow = 0, Phase = 0; int32 Set = 0; };

	UStaticMeshComponent* AddMesh(const TCHAR* Path, USceneComponent* Parent, UMaterialInterface* Material = nullptr);
	UInstancedStaticMeshComponent* AddInstances(const TCHAR* Path, UMaterialInterface* Material);
	UMaterialInstanceDynamic* Make(const TCHAR* Material);
	UMaterialInstanceDynamic* MakeGlow(FLinearColor Color, float Intensity, bool bBend);
	UMaterialInterface* SlotMaterial(FName Slot);
	void AddSet(const TCHAR* Folder, USceneComponent* Parent);
	void AddCone(int32 Set, FVector Origin, FVector Target, FLinearColor Color, float Glow);
	void AddLight(USceneComponent* Parent, FVector Location, FLinearColor Color, float Intensity, float Radius, float Size);
	void PresentNotes(const FQuintRun* Run, double Time, float DeltaSeconds);
	void PresentPads(const FQuintRun* Run, double Time, double Beat, float DeltaSeconds);
	void PresentSparks(float DeltaSeconds);

	UPROPERTY() TObjectPtr<UCameraComponent> Camera;
	UPROPERTY() TArray<TObjectPtr<USceneComponent>> Sets;
	UPROPERTY() TObjectPtr<UWidgetComponent> Screen;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Tablet;
	/** Highway, console and rail holograms for 3, 4 and 5 lanes. */
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Tracks;
	UPROPERTY() TMap<FName, TObjectPtr<UMaterialInterface>> Slots;
	UPROPERTY() TArray<TObjectPtr<UMaterialInstanceDynamic>> Owned;
	UPROPERTY() TObjectPtr<UTexture2D> SpectrumTexture;
	UPROPERTY() TObjectPtr<UTexture2D> WaveTexture;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Cars;
	UPROPERTY() TObjectPtr<UInstancedStaticMeshComponent> LedsDark;
	UPROPERTY() TObjectPtr<UInstancedStaticMeshComponent> LedsLow;
	UPROPERTY() TObjectPtr<UInstancedStaticMeshComponent> LedsHigh;

	FPad Pads[Quint::NumPads];
	TArray<FNoteVisual> Visuals;
	TArray<FSpark> Sparks;
	TArray<FCone> Cones;
	TArray<float> Bands, Wave;
	struct FPulse { UMaterialInstanceDynamic* Material; float Base; };
	TArray<FPulse> Neon, Meters;
	UMaterialInstanceDynamic* PowerRim = nullptr;
	UMaterialInstanceDynamic* PowerCore = nullptr;
	double BaseSpeed = 1000;
	float Overload = 0, Gloom = 0, Hurry = 0; // 0..1, how strongly an opponent's ability is felt
	float Energy = 0;
	int32 LedCount = -1, Lanes = Quint::NumPads;
	int32 ActiveSet = 0;
	bool bCalm = false;
	double Seconds = 0;
};
