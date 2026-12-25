#include "QuintName.h"

// All light enough to read on the dark panels; a test holds them to that.
const FQuintName::FStar FQuintName::Stars[17] = {
	{ 0x272A, FLinearColor(1.f, 0.56f, 0.03f) },   // circled white star: gold
	{ 0x2605, FLinearColor(1.f, 0.16f, 0.12f) },   // black star: red
	{ 0x2606, FLinearColor(0.16f, 0.62f, 1.f) },   // white star: sky
	{ 0x272B, FLinearColor(0.10f, 1.f, 0.45f) },   // open centre: mint
	{ 0x2726, FLinearColor(0.48f, 0.30f, 1.f) },   // black four-pointed: violet
	{ 0x2727, FLinearColor(1.f, 0.30f, 0.72f) },   // white four-pointed: pink
	{ 0x272C, FLinearColor(1.f, 0.26f, 0.04f) },   // black centre: orange
	{ 0x272D, FLinearColor(0.42f, 1.f, 0.06f) },   // outlined: lime
	{ 0x272E, FLinearColor(0.03f, 0.92f, 1.f) },   // heavy outlined: cyan
	{ 0x272F, FLinearColor(1.f, 0.10f, 0.40f) },   // pinwheel: rose
	{ 0x2730, FLinearColor(0.72f, 0.52f, 1.f) },   // shadowed: lavender
	{ 0x2734, FLinearColor(1.f, 0.48f, 0.32f) },   // eight-pointed black: peach
	{ 0x2735, FLinearColor(0.05f, 0.80f, 0.62f) }, // eight-pointed pinwheel: teal
	{ 0x2736, FLinearColor(0.86f, 1.f, 0.36f) },   // six-pointed: lemon
	{ 0x2737, FLinearColor(0.52f, 0.86f, 1.f) },   // eight-pointed rectilinear: ice
	{ 0x2738, FLinearColor(1.f, 0.22f, 1.f) },     // heavy eight-pointed: magenta
	{ 0x2739, FLinearColor(0.80f, 0.90f, 1.f) },   // twelve-pointed: silver
};

FQuintName::FQuintName(const FString& Raw)
{
	for (const TCHAR Mark : Raw)
	{
		// U+1CBB and U+1CBC are the unassigned slots of the Georgian Extended block; the letters around them are real.
		if (Mark == 0x00A0 || Mark == 0x1CBB || Mark == 0x1CBC) { bMarker = true; continue; }
		int32 Found = 0;
		while (Found < UE_ARRAY_COUNT(Stars) && Stars[Found].Mark != Mark) ++Found;
		if (Found < UE_ARRAY_COUNT(Stars)) { if (Star == INDEX_NONE) Star = Found; continue; }
		if (Mark != 0xFE0E && Mark != 0xFE0F) Text.AppendChar(Mark); // variation selectors that can follow a star
	}
	Text.TrimStartAndEndInline();
	if (Text.IsEmpty()) Text = TEXT("PLAYER");
}
