#include "QuintStage.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "Camera/CameraComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Components/WidgetComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Kismet/KismetMaterialLibrary.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Materials/MaterialParameterCollection.h"
#include "QuintLibrary.h"
#include "QuintMusic.h"

// Layout shared with Tools/build_meshes.py: the player stands at the origin and the highway runs along +X.
static const FVector CameraAt(0, 0, 286);
static constexpr double CameraPitch = -17.8, CameraFov = 74.98, Focal = 876;
static constexpr double PadX = 417, FarX = 2280, PadStep = 100;
static constexpr int32 VisualCount = 96;
static constexpr int32 LedsPerSide = 54;

static const FLinearColor Cyan(0.02f, 0.62f, 0.95f), Violet(0.45f, 0.05f, 1.f), Red(1.f, 0.03f, 0.12f);

/** World position of a pixel of the 1344x756 reference frame at the given depth. */
static FVector FromReference(double Px, double Py, double Depth)
{
	const double Right = (Px - 672) / Focal * Depth, Down = (Py - 378) / Focal * Depth;
	const double C = FMath::Cos(FMath::DegreesToRadians(-CameraPitch)), S = FMath::Sin(FMath::DegreesToRadians(-CameraPitch));
	return CameraAt + FVector(Depth * C - Down * S, Right, -Depth * S - Down * C);
}

void AQuintStage::FNoteVisual::Hide()
{
	if (Index == INDEX_NONE) return;
	Index = INDEX_NONE;
	for (UStaticMeshComponent* Part : { Body, Rim, Core, Tail, Hold }) Part->SetVisibility(false);
}

AQuintStage::AQuintStage()
{
	RootComponent = CreateDefaultSubobject<USceneComponent>("Root");
	Camera = CreateDefaultSubobject<UCameraComponent>("Camera");
	Camera->SetupAttachment(RootComponent);
	Camera->SetRelativeLocationAndRotation(CameraAt, FRotator(CameraPitch, 0, 0));
	Camera->SetFieldOfView(float(CameraFov));
	// Keep the whole console in frame on wide and narrow windows alike.
	Camera->SetAspectRatio(16.f / 9.f);
	Camera->bOverrideAspectRatioAxisConstraint = true;
	Camera->SetAspectRatioAxisConstraint(AspectRatio_MaintainYFOV);

	FPostProcessSettings& Post = Camera->PostProcessSettings;
	Post.bOverride_AutoExposureMethod = true;
	Post.AutoExposureMethod = AEM_Manual;
	Post.bOverride_AutoExposureApplyPhysicalCameraExposure = true;
	Post.AutoExposureApplyPhysicalCameraExposure = false;
	Post.bOverride_AutoExposureBias = true;
	Post.AutoExposureBias = 0;
	Post.bOverride_BloomIntensity = true;
	Post.BloomIntensity = 0.8f;
	Post.bOverride_BloomThreshold = true;
	Post.BloomThreshold = 0.7f;
	Post.bOverride_FilmSlope = Post.bOverride_FilmToe = true;
	Post.FilmSlope = 0.86f;
	Post.FilmToe = 0.47f;
	Post.bOverride_VignetteIntensity = true;
	Post.VignetteIntensity = 0.35f;
	Post.bOverride_MotionBlurAmount = true;
	Post.MotionBlurAmount = 0;
	Post.bOverride_ColorSaturation = true;
	Post.ColorSaturation = FVector4(1.12, 1.12, 1.12, 1);
}

// ---------------------------------------------------------------- building

UMaterialInstanceDynamic* AQuintStage::Make(const TCHAR* Material)
{
	UMaterialInterface* Parent = LoadObject<UMaterialInterface>(nullptr, *FString::Printf(TEXT("/Game/Materials/%s.%s"), Material, Material));
	UMaterialInstanceDynamic* Instance = UMaterialInstanceDynamic::Create(Parent, this);
	Owned.Add(Instance);
	return Instance;
}

UMaterialInstanceDynamic* AQuintStage::MakeGlow(FLinearColor Color, float Intensity, bool bBend)
{
	UMaterialInstanceDynamic* Glow = Make(bBend ? TEXT("M_HwGlow") : TEXT("M_Glow"));
	Glow->SetVectorParameterValue("Color", Color);
	Glow->SetScalarParameterValue("Intensity", Intensity);
	return Glow;
}

UMaterialInterface* AQuintStage::SlotMaterial(FName Slot)
{
	if (const TObjectPtr<UMaterialInterface>* Known = Slots.Find(Slot)) return *Known;

	// roughness, metallic, wear, noise scale
	struct FSurface { const TCHAR* Name; FLinearColor Color; FLinearColor Surface; };
	static const FSurface Surfaces[] = {
		{ TEXT("HwSurface"), FLinearColor(0.006f, 0.007f, 0.010f), FLinearColor(0.13f, 0.f, 0.55f, 0.010f) },
		{ TEXT("HwTrim"), FLinearColor(0.10f, 0.11f, 0.13f), FLinearColor(0.35f, 0.9f, 0.1f, 0.02f) },
		{ TEXT("HwMetal"), FLinearColor(0.035f, 0.038f, 0.045f), FLinearColor(0.36f, 0.85f, 0.35f, 0.03f) },
		{ TEXT("Brushed"), FLinearColor(0.055f, 0.058f, 0.066f), FLinearColor(0.34f, 0.9f, 0.4f, 0.03f) },
		{ TEXT("Metal"), FLinearColor(0.045f, 0.050f, 0.062f), FLinearColor(0.42f, 0.8f, 0.45f, 0.02f) },
		{ TEXT("Black"), FLinearColor(0.012f, 0.012f, 0.014f), FLinearColor(0.42f, 0.1f, 0.2f, 0.03f) },
		{ TEXT("PadCap"), FLinearColor(0.020f, 0.021f, 0.024f), FLinearColor(0.48f, 0.2f, 0.25f, 0.05f) },
		{ TEXT("Brass"), FLinearColor(0.60f, 0.38f, 0.14f), FLinearColor(0.3f, 1.f, 0.2f, 0.03f) },
		{ TEXT("Chrome"), FLinearColor(0.55f, 0.57f, 0.62f), FLinearColor(0.16f, 1.f, 0.1f, 0.03f) },
		{ TEXT("Wall"), FLinearColor(0.045f, 0.050f, 0.062f), FLinearColor(0.72f, 0.f, 0.6f, 0.006f) },
		{ TEXT("Ceiling"), FLinearColor(0.018f, 0.020f, 0.026f), FLinearColor(0.8f, 0.f, 0.3f, 0.006f) },
		{ TEXT("Floor"), FLinearColor(0.040f, 0.043f, 0.052f), FLinearColor(0.34f, 0.f, 0.95f, 0.006f) },
		{ TEXT("Deck"), FLinearColor(0.026f, 0.030f, 0.040f), FLinearColor(0.30f, 0.f, 0.9f, 0.006f) },
		{ TEXT("Foam"), FLinearColor(0.020f, 0.021f, 0.026f), FLinearColor(0.9f, 0.f, 0.3f, 0.03f) },
		{ TEXT("Truss"), FLinearColor(0.040f, 0.044f, 0.055f), FLinearColor(0.45f, 0.8f, 0.2f, 0.03f) },
		{ TEXT("Cone"), FLinearColor(0.016f, 0.016f, 0.018f), FLinearColor(0.6f, 0.f, 0.2f, 0.05f) },
		{ TEXT("DrumShell"), FLinearColor(0.055f, 0.058f, 0.070f), FLinearColor(0.22f, 0.7f, 0.2f, 0.02f) },
		{ TEXT("DrumHead"), FLinearColor(0.06f, 0.06f, 0.07f), FLinearColor(0.55f, 0.f, 0.1f, 0.03f) },
		{ TEXT("Rack"), FLinearColor(0.11f, 0.12f, 0.14f), FLinearColor(0.4f, 0.8f, 0.2f, 0.03f) },
		{ TEXT("Ivory"), FLinearColor(0.42f, 0.43f, 0.46f), FLinearColor(0.35f, 0.f, 0.05f, 0.03f) },
		{ TEXT("Wood"), FLinearColor(0.15f, 0.050f, 0.018f), FLinearColor(0.3f, 0.f, 0.5f, 0.03f) },
	};
	struct FGlow { const TCHAR* Name; FLinearColor Color; float Intensity; bool bNeon; };
	static const FGlow Glows[] = {
		{ TEXT("GlowCyan"), Cyan, 3.4f, true }, { TEXT("GlowViolet"), Violet, 3.4f, true }, { TEXT("GlowRed"), Red, 3.4f, true },
		{ TEXT("LedGreen"), FLinearColor(0.05f, 1.f, 0.15f), 4, false }, { TEXT("LedAmber"), FLinearColor(1.f, 0.4f, 0.04f), 4, false },
		{ TEXT("LedRed"), FLinearColor(1.f, 0.03f, 0.03f), 4, false },
		{ TEXT("ScreenWarm"), FLinearColor(1.f, 0.35f, 0.06f), 0.9f, false }, { TEXT("ScreenCool"), FLinearColor(0.12f, 0.42f, 0.8f), 0.7f, false },
		{ TEXT("Mountain"), FLinearColor(0.016f, 0.036f, 0.066f), 1, false },
		{ TEXT("CityCyan"), Cyan, 0.45f, true }, { TEXT("CityViolet"), FLinearColor(0.8f, 0.08f, 0.9f), 0.35f, true }, { TEXT("CityRed"), Red, 0.4f, true },
	};
	struct FMeter { const TCHAR* Name; const TCHAR* Material; FLinearColor Low, High; float Bars, Rows; };
	static const FMeter MeterLooks[] = {
		{ TEXT("EqCyan"), TEXT("M_Eq"), FLinearColor(0.02f, 0.85f, 0.35f), FLinearColor(0.10f, 0.40f, 1.f), 6, 24 },
		{ TEXT("EqViolet"), TEXT("M_Eq"), FLinearColor(0.85f, 0.05f, 0.9f), FLinearColor(0.20f, 0.10f, 1.f), 9, 24 },
		{ TEXT("EqRed"), TEXT("M_Eq"), FLinearColor(1.f, 0.03f, 0.22f), FLinearColor(0.55f, 0.08f, 1.f), 6, 24 },
		{ TEXT("HoloCyan"), TEXT("M_HoloEq"), FLinearColor(0.02f, 0.8f, 0.9f), FLinearColor(0.15f, 0.45f, 1.f), 7, 34 },
		{ TEXT("HoloViolet"), TEXT("M_HoloEq"), FLinearColor(0.95f, 0.05f, 0.7f), FLinearColor(0.40f, 0.12f, 1.f), 7, 34 },
		{ TEXT("RailEq"), TEXT("M_RailEq"), FLinearColor(0.02f, 0.55f, 1.f), FLinearColor(1.f, 0.03f, 0.35f), 46, 15 },
	};

	const FString Name = Slot.ToString();
	UMaterialInstanceDynamic* Result = nullptr;
	for (const FSurface& Look : Surfaces)
	{
		if (Name != Look.Name) continue;
		Result = Make(Name.StartsWith(TEXT("Hw")) ? TEXT("M_HwSurface") : TEXT("M_Surface"));
		Result->SetVectorParameterValue("Color", Look.Color);
		Result->SetVectorParameterValue("Surface", Look.Surface);
	}
	for (const FGlow& Look : Glows)
	{
		if (Name != Look.Name) continue;
		Result = MakeGlow(Look.Color, Look.Intensity, false);
		if (Look.bNeon) Neon.Add({ Result, Look.Intensity });
	}
	for (const FMeter& Look : MeterLooks)
	{
		if (Name != Look.Name) continue;
		Result = Make(Look.Material);
		Result->SetVectorParameterValue("Low", Look.Low);
		Result->SetVectorParameterValue("High", Look.High);
		Result->SetScalarParameterValue("Bars", Look.Bars);
		Result->SetScalarParameterValue("Rows", Look.Rows);
		Result->SetTextureParameterValue("Spectrum", SpectrumTexture);
		Meters.Add({ Result, Name == TEXT("RailEq") ? 0.f : 1.f });
	}
	if (Name == TEXT("Wave"))
	{
		Result = Make(TEXT("M_Wave"));
		Result->SetVectorParameterValue("Color", FLinearColor(0.03f, 0.75f, 0.85f));
		Result->SetTextureParameterValue("Wave", WaveTexture);
	}
	if (Name == TEXT("Booth")) Result = Make(TEXT("M_Booth"));
	if (Name == TEXT("Building")) Result = Make(TEXT("M_Building"));
	if (Name == TEXT("Sky")) Result = Make(TEXT("M_Sky"));
	if (!Result)
	{
		UE_LOG(LogTemp, Warning, TEXT("QUINT: no look for material slot %s"), *Name);
		Result = Make(TEXT("M_Surface"));
	}
	Slots.Add(Slot, Result);
	return Result;
}

UStaticMeshComponent* AQuintStage::AddMesh(const TCHAR* Path, USceneComponent* Parent, UMaterialInterface* Material)
{
	UStaticMesh* Mesh = LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Game/Stage/%s.%s"), Path, *FPaths::GetBaseFilename(Path)));
	UStaticMeshComponent* Component = NewObject<UStaticMeshComponent>(this);
	Component->SetupAttachment(Parent ? Parent : RootComponent.Get());
	Component->SetStaticMesh(Mesh);
	Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	if (Mesh)
	{
		const TArray<FStaticMaterial>& Materials = Mesh->GetStaticMaterials();
		for (int32 Index = 0; Index < Materials.Num(); ++Index)
		{
			Component->SetMaterial(Index, Material ? Material : SlotMaterial(Materials[Index].MaterialSlotName));
		}
	}
	Component->RegisterComponent();
	return Component;
}

UInstancedStaticMeshComponent* AQuintStage::AddInstances(const TCHAR* Path, UMaterialInterface* Material)
{
	UInstancedStaticMeshComponent* Component = NewObject<UInstancedStaticMeshComponent>(this);
	Component->SetupAttachment(RootComponent);
	Component->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Game/Stage/%s.%s"), Path, *FPaths::GetBaseFilename(Path))));
	Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	Component->SetMaterial(0, Material);
	Component->SetCastShadow(false);
	Component->SetBoundsScale(4);
	Component->RegisterComponent();
	return Component;
}

void AQuintStage::AddSet(const TCHAR* Folder, USceneComponent* Parent)
{
	IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>("AssetRegistry").Get();
	const FString Path = FString(TEXT("/Game/Stage/")) + Folder;
	Registry.ScanPathsSynchronous({ Path });
	TArray<FAssetData> Assets;
	Registry.GetAssetsByPath(FName(*Path), Assets);
	for (const FAssetData& Asset : Assets)
	{
		if (!Asset.IsInstanceOf<UStaticMesh>()) continue;
		const FString Name = Asset.AssetName.ToString();
		UStaticMeshComponent* Mesh = AddMesh(*(FString(Folder) / Name), Parent);
		if (Name.StartsWith(TEXT("SM_City")) || Name == TEXT("SM_Sky") || Name == TEXT("SM_Mountains") || Name == TEXT("SM_RoofEq"))
		{
			Mesh->SetCastShadow(false);
			Mesh->SetAffectDistanceFieldLighting(false);
		}
	}
}

void AQuintStage::AddLight(USceneComponent* Parent, FVector Location, FLinearColor Color, float Intensity, float Radius, float Size)
{
	UPointLightComponent* Light = NewObject<UPointLightComponent>(this);
	Light->SetupAttachment(Parent);
	Light->SetRelativeLocation(Location);
	Light->SetMobility(EComponentMobility::Movable);
	Light->IntensityUnits = ELightUnits::Candelas;
	Light->SetIntensity(Intensity);
	Light->SetLightColor(Color);
	Light->SetAttenuationRadius(Radius);
	Light->SetSourceRadius(Size);
	Light->SetSoftSourceRadius(Size);
	Light->SetSpecularScale(0.35f); // the fill should not wash out the glossy highway
	Light->SetCastShadows(false);
	Light->RegisterComponent();
}

void AQuintStage::AddCone(int32 Set, FVector Origin, FVector Target, FLinearColor Color, float Glow)
{
	const FVector Aim = (Target - Origin).GetSafeNormal();
	FCone& Cone = Cones.AddDefaulted_GetRef();
	Cone.Set = Set;
	Cone.Glow = Glow;
	Cone.Phase = Cones.Num() * 1.7f;
	Cone.Beam = Make(TEXT("M_Beam"));
	Cone.Beam->SetVectorParameterValue("Color", Color);
	UStaticMeshComponent* Mesh = AddMesh(TEXT("Props/SM_LightCone"), Sets[Set], Cone.Beam);
	Mesh->SetRelativeLocationAndRotation(Origin + Aim * 14, Aim.Rotation());
	Mesh->SetRelativeScale3D(FVector(11, 3.4, 3.4));
	Mesh->SetCastShadow(false);
	Mesh->SetAffectDistanceFieldLighting(false);

	Cone.Light = NewObject<USpotLightComponent>(this);
	Cone.Light->SetupAttachment(Sets[Set]);
	Cone.Light->SetRelativeLocationAndRotation(Origin + Aim * 30, Aim.Rotation());
	Cone.Light->SetMobility(EComponentMobility::Movable);
	Cone.Light->IntensityUnits = ELightUnits::Candelas;
	Cone.Intensity = 26;
	Cone.Light->SetLightColor(Color);
	Cone.Light->SetInnerConeAngle(8);
	Cone.Light->SetOuterConeAngle(24);
	Cone.Light->SetAttenuationRadius(2600);
	Cone.Light->SetCastShadows(false);
	Cone.Light->RegisterComponent();
}

void AQuintStage::Build(TSharedRef<SWidget> ScoreScreen)
{
	Bands.SetNumZeroed(32);
	Wave.SetNumZeroed(64);
	auto Strip = [](int32 Width)
	{
		UTexture2D* Texture = UTexture2D::CreateTransient(Width, 1, PF_R32_FLOAT);
		Texture->SRGB = false;
		Texture->Filter = TF_Nearest;
		Texture->AddressX = TA_Clamp;
		Texture->UpdateResource();
		return Texture;
	};
	SpectrumTexture = Strip(Bands.Num());
	WaveTexture = Strip(Wave.Num());

	for (int32 Index = 0; Index < 2; ++Index)
	{
		USceneComponent* Set = NewObject<USceneComponent>(this);
		Set->SetupAttachment(RootComponent);
		Set->RegisterComponent();
		Sets.Add(Set);
	}
	AddSet(TEXT("Studio"), Sets[0]);
	AddSet(TEXT("Rooftop"), Sets[1]);

	const FLinearColor SoftCyan(0.12f, 0.62f, 1.f), SoftViolet(0.50f, 0.16f, 1.f);
	const double SpotsA[][4] = { { 330, 26, 1900, 0 }, { 556, 54, 2250, 0 }, { 860, 76, 2250, 1 }, { 985, 56, 2150, 1 }, { 1096, 42, 2000, 1 } };
	for (const auto& S : SpotsA) AddCone(0, FromReference(S[0], S[1], S[2]), FVector(1500, S[3] ? 500 : -300, -260), S[3] ? SoftViolet : SoftCyan, 0.32f);
	const double SpotsB[][3] = { { 228, 48, 1500 }, { 337, 74, 1750 }, { 1005, 74, 1750 }, { 1114, 48, 1500 } };
	for (const auto& S : SpotsB) AddCone(1, FromReference(S[0], S[1], S[2]), FVector(1700, S[0] < 672 ? -900 : 900, -260), S[0] < 672 ? SoftCyan : SoftViolet, 0.3f);
	AddCone(1, FromReference(360, 288, 1500) + FVector(0, 0, 26), FromReference(470, -200, 1700), SoftCyan, 0.4f);
	AddCone(1, FromReference(985, 288, 1500) + FVector(0, 0, 26), FromReference(875, -200, 1700), SoftViolet, 0.4f);

	// Studio: cyan from the left, violet from the right, and a quiet key over the console.
	AddLight(Sets[0], FVector(1500, -1150, 300), SoftCyan, 170, 2600, 60);
	AddLight(Sets[0], FVector(2350, -650, 420), SoftCyan, 130, 1700, 60);
	AddLight(Sets[0], FVector(2350, 750, 420), SoftViolet, 130, 1900, 60);
	AddLight(Sets[0], FVector(1500, 1150, 300), SoftViolet, 130, 2600, 60);
	AddLight(Sets[0], FVector(900, 1250, 0), Red, 25, 1300, 60);
	AddLight(Sets[1], FVector(1500, -1100, 200), SoftCyan, 170, 2800, 80);
	AddLight(Sets[1], FVector(1500, 1100, 200), SoftViolet, 150, 2800, 80);
	AddLight(RootComponent, FVector(150, -500, 420), FLinearColor(0.45f, 0.75f, 1.f), 55, 1600, 80);
	AddLight(RootComponent, FVector(150, 500, 420), FLinearColor(0.75f, 0.6f, 1.f), 55, 1600, 80);

	AddLight(RootComponent, FVector(1300, 0, 480), FLinearColor(0.5f, 0.68f, 1.f), 60, 3000, 120);

	// Console and highway
	for (int32 Count = 3; Count <= Quint::NumPads; ++Count)
	{
		UStaticMeshComponent* Highway = AddMesh(*FString::Printf(TEXT("Console/SM_Highway%d"), Count), nullptr);
		Highway->SetBoundsScale(3);
		UStaticMeshComponent* RailEq = AddMesh(*FString::Printf(TEXT("Console/SM_RailEq%d"), Count), nullptr);
		RailEq->SetBoundsScale(3);
		RailEq->SetCastShadow(false);
		Tracks.Append({ Highway, RailEq, AddMesh(*FString::Printf(TEXT("Console/SM_Console%d"), Count), nullptr) });
	}

	const FRotator ScreenTurn(-30.9, -69.2, -9.8);
	Tablet = AddMesh(TEXT("Console/SM_ScoreScreen"), nullptr);
	Tablet->SetRelativeRotation(ScreenTurn);
	Tablet->SetRelativeScale3D(FVector(0.822));
	Screen = NewObject<UWidgetComponent>(this);
	Screen->SetupAttachment(Tablet);
	Screen->SetWidgetSpace(EWidgetSpace::World);
	Screen->SetDrawSize(FVector2D(1000, 584));
	Screen->SetPivot(FVector2D(0.5, 0.5));
	Screen->SetRelativeLocationAndRotation(FVector(-0.6, 0, 0), FRotator(0, 180, 0));
	Screen->SetRelativeScale3D(FVector(0.246));
	Screen->SetBlendMode(EWidgetBlendMode::Opaque);
	Screen->SetMaterial(0, LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Materials/M_Tablet.M_Tablet")));
	Screen->SetBackgroundColor(FLinearColor(0.004f, 0.008f, 0.013f));
	Screen->SetTintColorAndOpacity(FLinearColor(2.6f, 2.6f, 2.6f));
	Screen->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	Screen->SetCastShadow(false);
	Screen->RegisterComponent();
	Screen->SetSlateWidget(ScoreScreen);

	LedsDark = AddInstances(TEXT("Console/SM_RailLed"), MakeGlow(FLinearColor(0.03f, 0.05f, 0.06f), 0.4f, true));
	LedsLow = AddInstances(TEXT("Console/SM_RailLed"), MakeGlow(FLinearColor(0.02f, 0.8f, 0.85f), 1.8f, true));
	LedsHigh = AddInstances(TEXT("Console/SM_RailLed"), MakeGlow(FLinearColor(1.f, 0.05f, 0.45f), 2.2f, true));

	for (int32 Index = 0; Index < Quint::NumPads; ++Index)
	{
		FPad& Pad = Pads[Index];
		const FLinearColor Color = Quint::Schemes[0].Pads[Index]; // Configure sets the player's own
		auto Fx = [&](const TCHAR* Name)
		{
			UMaterialInstanceDynamic* Effect = Make(TEXT("M_Fx"));
			Effect->SetTextureParameterValue("Tex", LoadObject<UTexture2D>(nullptr, *FString::Printf(TEXT("/Game/Art/%s.%s"), Name, Name)));
			return Effect;
		};
		Pad.Rim = MakeGlow(Color, 1, false);
		Pad.Line = MakeGlow(Color, 1, true);
		Pad.Note = MakeGlow(Color, 2.6f, true);
		Pad.Core = MakeGlow(Color, 1.5f, true);
		Pad.Hold = Make(TEXT("M_Hold"));
		Pad.HoldLive = Make(TEXT("M_Hold"));
		Pad.HoldLive->SetScalarParameterValue("Held", 1);
		Pad.Beam = Fx(TEXT("fx_beam"));
		Pad.Burst = Fx(TEXT("fx_burst"));
		Pad.Shock = Make(TEXT("M_Shock"));
		Pad.Spark = MakeGlow(Color, 8, false);

		Pad.Body = AddMesh(TEXT("Console/SM_Pad"), nullptr);
		Pad.RimMesh = AddMesh(TEXT("Console/SM_PadRim"), nullptr, Pad.Rim);
		Pad.LineMesh = AddMesh(TEXT("Console/SM_LaneLine"), nullptr, Pad.Line);
		Pad.LineMesh->SetBoundsScale(3);
		Pad.LineMesh->SetCastShadow(false);

		auto Card = [&](const TCHAR* Mesh, UMaterialInterface* Material, FVector Offset, FRotator Turn, FVector Scale)
		{
			UStaticMeshComponent* Component = AddMesh(Mesh, nullptr, Material);
			Component->SetRelativeLocationAndRotation(FVector(PadX, 0, 0) + Offset, Turn);
			Component->SetRelativeScale3D(Scale);
			Component->SetCastShadow(false);
			Component->SetAffectDistanceFieldLighting(false);
			Component->SetVisibility(false);
			return Component;
		};
		Pad.ShockMesh = Card(TEXT("Notes/SM_Flat"), Pad.Shock, FVector(0, 0, 14), FRotator::ZeroRotator, FVector(1.9, 1.9, 1));
		Pad.BeamMesh = Card(TEXT("Notes/SM_Card"), Pad.Beam, FVector(4, 0, 2), FRotator(-8, 0, 0), FVector(1, 0.22, 2.5));
		Pad.BurstMesh = Card(TEXT("Notes/SM_Card"), Pad.Burst, FVector(-10, 0, -44), FRotator(-30, 0, 0), FVector(1, 1.5, 1.5));
		Pad.Sparks = AddInstances(TEXT("Console/SM_RailLed"), Pad.Spark);

		Pad.Label = NewObject<UTextRenderComponent>(this);
		Pad.Label->SetupAttachment(RootComponent);
		Pad.Label->SetRelativeLocationAndRotation(FVector(362.5, 0, 0.6), FRotator(90, 180, 0));
		Pad.Label->SetHorizontalAlignment(EHTA_Center);
		Pad.Label->SetVerticalAlignment(EVRTA_TextCenter);
		Pad.Label->SetWorldSize(17);
		Pad.Label->SetTextRenderColor(FColor(150, 155, 170));
		Pad.Label->RegisterComponent();
	}

	PowerRim = MakeGlow(FLinearColor(1.f, 0.55f, 0.06f), 5, true);
	PowerCore = MakeGlow(FLinearColor(1.f, 0.95f, 0.8f), 3.2f, true);
	for (int32 Index = 0; Index < VisualCount; ++Index)
	{
		FNoteVisual& Visual = Visuals.AddDefaulted_GetRef();
		auto Part = [&](const TCHAR* Mesh, UMaterialInterface* Material)
		{
			UStaticMeshComponent* Component = AddMesh(Mesh, nullptr, Material);
			Component->SetBoundsScale(6);
			Component->SetCastShadow(false);
			Component->SetVisibility(false);
			return Component;
		};
		Visual.Body = Part(TEXT("Notes/SM_Note"), SlotMaterial("HwMetal"));
		Visual.Rim = Part(TEXT("Notes/SM_NoteRim"), Pads[0].Note);
		Visual.Core = Part(TEXT("Notes/SM_NoteCore"), Pads[0].Core);
		Visual.Tail = Part(TEXT("Notes/SM_NoteRim"), Pads[0].Note);
		Visual.Hold = Part(TEXT("Notes/SM_Hold"), Pads[0].Hold);
	}

	for (int32 Index = 0; Index < 3; ++Index) Cars.Add(AddMesh(TEXT("Props/SM_FlyingCar"), Sets[1]));
}

void AQuintStage::Configure(const UQuintSave& Save, int32 Level)
{
	ActiveSet = FMath::Clamp(Save.Stage, 0, 1);
	for (int32 Index = 0; Index < Sets.Num(); ++Index) Sets[Index]->SetVisibility(Index == ActiveSet, true);
	bCalm = Save.bReducedMotion;
	BaseSpeed = (FarX - PadX) / Quint::ScrollTime * Save.NoteSpeed;
	UKismetMaterialLibrary::SetScalarParameterValue(this, LoadObject<UMaterialParameterCollection>(nullptr, TEXT("/Game/Materials/MPC_Stage.MPC_Stage")),
		"Curve", Save.bCurved ? 1.f : 0.f);
	Lanes = Quint::LevelLanes[Level];
	for (int32 Index = 0; Index < Tracks.Num(); ++Index) Tracks[Index]->SetVisibility(Index / 3 + 3 == Lanes);
	// The tablet is clamped to the left rail.
	Tablet->SetRelativeLocation(FVector(640, -64.9 - Lanes * PadStep / 2, 78.2));
	for (int32 Index = 0; Index < Quint::NumPads; ++Index)
	{
		FPad& Pad = Pads[Index];
		const bool bUsed = Quint::UsesPad(Level, Index);
		Pad.Y = bUsed ? Quint::PadOffset(Level, Index) * PadStep : 0;
		for (UStaticMeshComponent* Part : { Pad.Body, Pad.RimMesh, Pad.LineMesh }) Part->SetVisibility(bUsed);
		for (USceneComponent* Part : std::initializer_list<USceneComponent*>{ Pad.LineMesh, Pad.ShockMesh, Pad.BeamMesh, Pad.BurstMesh, Pad.Label })
		{
			FVector At = Part->GetRelativeLocation();
			At.Y = Pad.Y;
			Part->SetRelativeLocation(At);
		}
		Pad.Color = Quint::Schemes[Save.Scheme].Pads[Index];
		for (UMaterialInstanceDynamic* Part : { Pad.Line, Pad.Note, Pad.Hold, Pad.HoldLive, Pad.Beam, Pad.Burst, Pad.Shock }) Part->SetVectorParameterValue("Color", Pad.Color);
		Pad.Core->SetVectorParameterValue("Color", FMath::Lerp(Pad.Color, FLinearColor::White, 0.18f));
		Pad.Spark->SetVectorParameterValue("Color", FMath::Lerp(Pad.Color, FLinearColor::White, 0.35f));
		const FQuintKeySet& Keys = Save.KeysOf(UQuintSave::KeySetOf(Level));
		auto Name = [](const FKey& Key) { return Key.GetDisplayName(false).ToString().ToUpper(); };
		FString Label = bUsed ? Name(Keys.Main[Index]) : FString();
		if (!Label.IsEmpty() && Keys.Extra[Index].IsValid()) Label += TEXT(" / ") + Name(Keys.Extra[Index]);
		Pad.Label->SetText(FText::FromString(Label));
		Pad.Label->SetWorldSize(FMath::Clamp(17.f * 9 / FMath::Max(9, Label.Len()), 7.f, 17.f));
	}
	for (FNoteVisual& Visual : Visuals) Visual.Hide();
	LedCount = -1;
}

// ---------------------------------------------------------------- per frame

void AQuintStage::StartRun()
{
	for (FPad& Pad : Pads)
	{
		Pad.Hit = Pad.Wrong = 0;
		Pad.Age = 1;
	}
	for (FNoteVisual& Visual : Visuals) Visual.Hide();
	Sparks.Reset();
}

void AQuintStage::HandleEvent(const FQuintEvent& Event)
{
	FPad& Pad = Pads[Event.Pad];
	if (!Event.IsHit())
	{
		if (Event.Kind == EQuintJudgment::BadInput) Pad.Wrong = 1;
		return;
	}
	Pad.Hit = Event.Kind == EQuintJudgment::Perfect ? 1.f : 0.75f;
	Pad.Age = 0;
	const int32 Count = bCalm ? 0 : Event.Kind == EQuintJudgment::Perfect ? 26 : 14;
	for (int32 Index = 0; Index < Count && Sparks.Num() < 220; ++Index)
	{
		FSpark& Spark = Sparks.AddDefaulted_GetRef();
		Spark.Pad = Event.Pad;
		Spark.Position = FVector(PadX, Pad.Y, 14);
		const float Angle = FMath::FRandRange(0.f, UE_TWO_PI);
		Spark.Velocity = FVector(FMath::Cos(Angle) * 90, FMath::Sin(Angle) * 150, FMath::FRandRange(120.f, 430.f)) * FMath::FRandRange(0.5f, 1.15f);
		Spark.Life = FMath::FRandRange(0.22f, 0.6f);
	}
}

void AQuintStage::PresentNotes(const FQuintRun* Run, double Time, float DeltaSeconds)
{
	if (!Run)
	{
		for (FNoteVisual& Visual : Visuals) Visual.Hide();
		Overload = Gloom = Hurry = 0;
		return;
	}
	// Abilities used against this player ease in and out.
	auto Ease = [&](float& Value, bool bOn, float Rate) { Value += ((bOn ? 1.f : 0.f) - Value) * (1 - FMath::Exp(-DeltaSeconds * Rate)); };
	Ease(Overload, Run->ActiveEffect(EQuintPower::AmpOverload, Time) != nullptr, 6);
	Ease(Gloom, Run->ActiveEffect(EQuintPower::Blackout, Time) || (bCalm && Overload > 0.5f), 5);
	Ease(Hurry, Run->ActiveEffect(EQuintPower::Rush, Time) != nullptr, 4);
	const double Speed = BaseSpeed * (1 + 0.7 * Hurry);
	const double Ahead = (FarX - 40 - PadX) / Speed, Behind = 70 / Speed;
	bool Used[VisualCount] = {};
	// Long holds can outlast the notes after them, so look back a little further than the first pending note.
	for (int32 Index = FMath::Max(0, Run->FirstPending - 40); Index < Run->Notes.Num(); ++Index)
	{
		const FQuintRun::FNote& Note = Run->Notes[Index];
		if (Note.Time > Time + Ahead) break;
		const bool bHeld = Note.State == FQuintRun::ENote::Holding;
		if (Note.State == FQuintRun::ENote::Hit || Note.Time + Note.Duration < Time - Behind) continue;
		const int32 Slot = Index % VisualCount;
		if (Used[Slot]) continue;
		Used[Slot] = true;

		FNoteVisual& Visual = Visuals[Slot];
		const FPad& Pad = Pads[Note.Pad];
		const bool bMissed = Note.State == FQuintRun::ENote::Missed;
		const double Head = bHeld ? PadX : PadX + (Note.Time - Time) * Speed;
		const double Tail = FMath::Min(PadX + (Note.Time + Note.Duration - Time) * Speed, FarX - 20);
		const bool bFresh = Visual.Index != Index, bPowered = Run->IsPowered(Note);
		if (bFresh) Visual.Y = Pad.Y;
		if (bFresh || Visual.Pad != Note.Pad || Visual.bPowered != bPowered)
		{
			Visual.Index = Index;
			Visual.Pad = Note.Pad;
			Visual.bPowered = bPowered;
			UMaterialInterface* Dark = SlotMaterial("HwMetal");
			// Notes of an ability section are gold with a white centre in every lane.
			Visual.Rim->SetMaterial(0, bPowered ? PowerRim : Pad.Note);
			Visual.Tail->SetMaterial(0, bPowered ? PowerRim : Pad.Note);
			Visual.Core->SetMaterial(0, bPowered ? PowerCore : Pad.Core);
			Visual.Body->SetMaterial(0, Dark);
		}
		if (bMissed) for (UStaticMeshComponent* Part : { Visual.Rim, Visual.Core, Visual.Tail }) Part->SetMaterial(0, SlotMaterial("HwMetal"));
		Visual.Hold->SetMaterial(0, bHeld ? Pad.HoldLive : Pad.Hold);

		// Notes that change lanes slide across.
		Visual.Y += (Pad.Y - Visual.Y) * (bCalm ? 1 : 1 - FMath::Exp(-DeltaSeconds * 14));
		const double Y = Visual.Y + (Overload > 0 && !bCalm ? Overload * 9 * FMath::Sin(Seconds * 41 + Note.Time * 7) : 0);
		const bool bDark = Head > FarX - (FarX - PadX) * Gloom * 0.68;
		const bool bHead = Head > PadX - 70 && !bDark;
		const bool bHold = !bDark && Note.Duration > 0 && Tail > FMath::Max(Head, PadX) + 4 && !(bMissed && Head < PadX - 200);
		// Resetting on reuse keeps temporal upscaling from smearing a recycled note across the track.
		const ETeleportType Move = bFresh ? ETeleportType::ResetPhysics : ETeleportType::None;
		const FVector At(Head, Y, 0);
		for (UStaticMeshComponent* Part : { Visual.Body, Visual.Rim, Visual.Core })
		{
			Part->SetVisibility(bHead);
			Part->SetWorldLocation(At, false, nullptr, Move);
		}
		Visual.Tail->SetVisibility(bHold);
		Visual.Tail->SetWorldLocation(FVector(Tail, At.Y, 0), false, nullptr, Move);
		Visual.Hold->SetVisibility(bHold);
		const double From = FMath::Max(Head, bMissed ? 470.0 : PadX);
		Visual.Hold->SetWorldLocation(FVector(From, At.Y, 0), false, nullptr, Move);
		Visual.Hold->SetWorldScale3D(FVector(FMath::Max(0.01, (Tail - From) / 100), 1, 1));
	}
	for (int32 Slot = 0; Slot < VisualCount; ++Slot)
	{
		if (!Used[Slot]) Visuals[Slot].Hide();
	}
}

void AQuintStage::PresentPads(const FQuintRun* Run, double Time, double Beat, float DeltaSeconds)
{
	const float Pulse = bCalm ? 0 : FMath::Exp(-6 * float(Beat));
	for (int32 Index = 0; Index < Quint::NumPads; ++Index)
	{
		FPad& Pad = Pads[Index];
		const bool bDown = Run && Run->Pressed[Index], bHeld = Run && Run->IsHolding(Index);
		Pad.Hit = FMath::Max(bHeld ? 0.62f + 0.12f * FMath::Sin(Seconds * 34) : 0.f, Pad.Hit - DeltaSeconds * 3.4f);
		Pad.Wrong = FMath::Max(0.f, Pad.Wrong - DeltaSeconds * 4);
		Pad.Age = FMath::Min(1.f, Pad.Age + DeltaSeconds * 2.6f);
		if (bHeld && Pad.Age >= 1) Pad.Age = 0;

		// At a 1x multiplier the pads sit unlit, as in the calm reference frame, and gain colour as the streak grows.
		const float Lit = FMath::Clamp(FMath::Max3(Energy * 1.25f - 0.1f, bDown ? 1.f : 0.f, Pad.Hit), 0.f, 1.f);
		FLinearColor Rim = FMath::Lerp(NeutralColor(), Pad.Color, Lit);
		Rim = FMath::Lerp(Rim, Red, Pad.Wrong);
		const FQuintEffect* Broken = Run ? Run->BrokenString(Index, Time) : nullptr;
		Pad.Rim->SetVectorParameterValue("Color", Rim);
		Pad.Rim->SetScalarParameterValue("Intensity", FMath::Lerp(0.16f, 2.4f + Pulse * 0.6f, Lit) + Pad.Hit * 2.5f);
		if (Broken)
		{
			// Dead and red until it is hammered loose; every press shows progress.
			Pad.Rim->SetVectorParameterValue("Color", Red);
			Pad.Rim->SetScalarParameterValue("Intensity", 0.6f + 2.4f * Broken->Presses / Quint::StringPresses + (bDown ? 2 : 0));
		}
		Pad.Line->SetScalarParameterValue("Intensity", Broken ? 0.03f : 0.4f + Energy * 0.8f + (bDown ? 1.2f : 0) + Pad.Hit * 2);
		const FVector Pushed(PadX, Pad.Y, bDown ? -3.5 : 0);
		Pad.Body->SetRelativeLocation(Pushed);
		Pad.RimMesh->SetRelativeLocation(Pushed);

		const bool bGlow = Pad.Hit > 0.01f;
		Pad.BeamMesh->SetVisibility(bGlow);
		Pad.BurstMesh->SetVisibility(bGlow);
		Pad.Beam->SetScalarParameterValue("Intensity", Pad.Hit * Pad.Hit * 1.6f);
		Pad.Burst->SetScalarParameterValue("Intensity", Pad.Hit * Pad.Hit * 1.7f);
		Pad.BurstMesh->SetRelativeScale3D(FVector(1, 1.25 + 0.5 * (1 - Pad.Hit), 1.25 + 0.5 * (1 - Pad.Hit)));
		Pad.ShockMesh->SetVisibility(Pad.Age < 1);
		Pad.Shock->SetScalarParameterValue("Age", Pad.Age);
	}
}

void AQuintStage::PresentSparks(float DeltaSeconds)
{
	TArray<FTransform> Moves[Quint::NumPads];
	for (int32 Index = Sparks.Num() - 1; Index >= 0; --Index)
	{
		FSpark& Spark = Sparks[Index];
		Spark.Life -= DeltaSeconds;
		if (Spark.Life <= 0)
		{
			Sparks.RemoveAtSwap(Index);
			continue;
		}
		Spark.Velocity.Z -= 620 * DeltaSeconds;
		Spark.Position += Spark.Velocity * DeltaSeconds;
		const float Fade = FMath::Min(1.f, Spark.Life * 5);
		// The tick mesh is 7 x 15 x 3 cm; stretch its long side along the spark's path.
		Moves[Spark.Pad].Add(FTransform(FRotationMatrix::MakeFromY(Spark.Velocity).ToQuat(), Spark.Position,
			FVector(0.16, 0.10 + Spark.Velocity.Size() * 0.0024, 0.35) * Fade));
	}
	for (int32 Pad = 0; Pad < Quint::NumPads; ++Pad)
	{
		UInstancedStaticMeshComponent* Mesh = Pads[Pad].Sparks;
		if (!Mesh->GetInstanceCount() && !Moves[Pad].Num()) continue;
		Mesh->ClearInstances();
		Mesh->AddInstances(Moves[Pad], false, true);
	}
}

void AQuintStage::Present(const FQuintRun* Run, double Time, double Beat, const UQuintMusic& Music, float DeltaSeconds)
{
	Seconds += DeltaSeconds;
	static const float Steps[] = { 0.f, 0.12f, 0.42f, 0.72f, 1.f };
	const float Wanted = Run ? Steps[Run->Multiplier()] : 0.35f;
	Energy += (Wanted - Energy) * (1 - FMath::Exp(-DeltaSeconds * (Wanted > Energy ? 3.f : 7.f)));
	const float Pulse = bCalm ? 0 : FMath::Exp(-6 * float(Beat));

	PresentNotes(Run, Time, DeltaSeconds);
	const float Shake = Run && !bCalm ? Overload : 0;
	Camera->SetRelativeLocationAndRotation(CameraAt + FVector(0, FMath::Sin(Seconds * 37) * 5, FMath::Sin(Seconds * 53) * 4) * Shake,
		FRotator(CameraPitch + FMath::Sin(Seconds * 47) * 0.35 * Shake, 0, FMath::Sin(Seconds * 31) * 1.3 * Shake));
	PresentPads(Run, Time, Beat, DeltaSeconds);
	PresentSparks(DeltaSeconds);

	TArray<float> Fresh;
	Fresh.SetNumZeroed(Bands.Num());
	Music.GetSpectrum(Fresh);
	for (int32 Index = 0; Index < Bands.Num(); ++Index) Bands[Index] = FMath::Max(Fresh[Index], Bands[Index] - DeltaSeconds * 1.6f);
	Music.GetWave(Wave);
	auto Upload = [](UTexture2D* Texture, const TArray<float>& Values)
	{
		const int32 Bytes = Values.Num() * sizeof(float);
		uint8* Copy = static_cast<uint8*>(FMemory::Malloc(Bytes));
		FMemory::Memcpy(Copy, Values.GetData(), Bytes);
		Texture->UpdateTextureRegions(0, 1, new FUpdateTextureRegion2D(0, 0, 0, 0, Values.Num(), 1), Bytes, sizeof(float), Copy,
			[](uint8* Data, const FUpdateTextureRegion2D* Region) { FMemory::Free(Data); delete Region; });
	};
	Upload(SpectrumTexture, Bands);
	Upload(WaveTexture, Wave);

	const float Bass = (Bands[1] + Bands[2] + Bands[3]) / 3;
	for (const FPulse& Tube : Neon) Tube.Material->SetScalarParameterValue("Intensity", Tube.Base * (0.55f + Energy * 0.45f + Pulse * Energy * 0.35f));
	for (const FPulse& Meter : Meters)
	{
		// The rail holograms only appear from a 3x multiplier up.
		Meter.Material->SetScalarParameterValue("Intensity", Meter.Base > 0 ? 0.5f + Energy * 0.6f : FMath::Clamp((Energy - 0.45f) * 2.4f, 0.f, 1.3f));
	}
	for (FCone& Cone : Cones)
	{
		const float Flicker = bCalm ? 1.f : 0.85f + 0.25f * Bass + 0.12f * FMath::Sin(Seconds * 0.7 + Cone.Phase);
		const float Power = FMath::Clamp((Energy - 0.08f) * 1.2f, 0.f, 1.f) * Flicker;
		Cone.Beam->SetScalarParameterValue("Intensity", Cone.Glow * Power);
		Cone.Light->SetIntensity(Cone.Intensity * (0.3f + Power));
	}

	// Rail lights count up to the next multiplier.
	const int32 Lit = !Run ? LedsPerSide / 2 : Run->Multiplier() == 4 ? LedsPerSide : (Run->Streak % 10) * LedsPerSide / 10;
	if (Lit != LedCount)
	{
		LedCount = Lit;
		TArray<FTransform> Dark, Low, High;
		for (int32 Index = 0; Index < LedsPerSide; ++Index)
		{
			TArray<FTransform>& List = Index >= Lit ? Dark : Index < LedsPerSide / 2 ? Low : High;
			for (double Side : { -1.0, 1.0 }) List.Add(FTransform(FVector(505 + Index * 14.0, Side * (Lanes * PadStep / 2 + 24), 13.6)));
		}
		auto Fill = [](UInstancedStaticMeshComponent* Mesh, const TArray<FTransform>& Transforms)
		{
			Mesh->ClearInstances();
			Mesh->AddInstances(Transforms, false);
		};
		Fill(LedsDark, Dark);
		Fill(LedsLow, Low);
		Fill(LedsHigh, High);
	}

	if (ActiveSet == 1 && !bCalm)
	{
		for (int32 Index = 0; Index < Cars.Num(); ++Index)
		{
			const double Travel = FMath::Fmod(Seconds * (150 + Index * 60) + Index * 3100.0, 9000.0) - 4500;
			const double Way = Index % 2 ? -1 : 1;
			Cars[Index]->SetRelativeLocationAndRotation(FVector(3600 + Index * 900, Travel * Way, 120 + Index * 130 + 14 * FMath::Sin(Seconds + Index)), FRotator(0, Way > 0 ? 0 : 180, 0));
		}
	}
	UKismetMaterialLibrary::SetScalarParameterValue(this, LoadObject<UMaterialParameterCollection>(nullptr, TEXT("/Game/Materials/MPC_Stage.MPC_Stage")),
		"Beat", Pulse * Energy);
}
