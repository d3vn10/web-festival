using UnrealBuildTool;

public class QUINT : ModuleRules
{
	public QUINT(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PrivateDependencyModuleNames.AddRange(new[]
		{
			"Core", "CoreUObject", "Engine", "InputCore", "Slate", "SlateCore", "UMG", "AudioMixer", "AssetRegistry",
			"ImageWrapper", "RHI", "RenderCore", "Json", "Sockets", "Networking"
		});
		// The song packages hold multichannel Ogg Vorbis, which the engine's own decoder caps at eight channels.
		PrivateDependencyModuleNames.Add("VorbisAudioDecoder"); // loads the Vorbis DLLs
		AddEngineThirdPartyPrivateStaticDependencies(Target, "UEOgg", "Vorbis", "VorbisFile", "Steamworks");
	}
}
