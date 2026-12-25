#pragma once

#include "CoreMinimal.h"

/**
 * A player's name with its easter eggs applied. A star anywhere colours the name (the first one wins, and a circled
 * white star makes it gold); a blank Georgian Extended character or a no-break space writes it in marker pen.
 * The characters that do this are not part of Text.
 */
struct FQuintName
{
	FString Text;
	bool bMarker = false;
	int32 Star = INDEX_NONE;

	explicit FQuintName(const FString& Raw);
	FLinearColor Color(FLinearColor Plain) const { return Star == INDEX_NONE ? Plain : Stars[Star].Color; }

	struct FStar { TCHAR Mark; FLinearColor Color; };
	static const FStar Stars[17];
};

namespace Quint
{
	/** For names inside a sentence, where styling is not possible. */
	inline FString PlainName(const FString& Raw) { return FQuintName(Raw).Text; }
}
