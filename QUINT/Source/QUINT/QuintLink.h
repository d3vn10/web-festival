#pragma once

#include "CoreMinimal.h"

enum class EQuintOpen : uint8 { Open, Friends, Invite, Count };

struct FQuintPeer
{
	uint64 Id = 0;
	FString Name;
};

/** A room other players can see before joining. */
struct FQuintListing
{
	uint64 Room = 0;
	TMap<FString, FString> Tags;
	int32 Players = 0, Seats = 0;
};

struct FQuintFriend
{
	uint64 Id = 0;
	FString Name;
	uint64 Room = 0; // the room they are in, when it can be joined
	bool operator==(const FQuintFriend&) const = default;
};

/** Finds players and carries bytes between them. Knows nothing about songs or rounds. */
class IQuintLink
{
public:
	static constexpr int32 Seats = 8;

	/** Connects through Steam. With -QuintLocal, development builds connect copies of the game on this PC instead. */
	static TUniquePtr<IQuintLink> Make();
	virtual ~IQuintLink() = default;

	/** Why playing online is not possible right now, or empty. */
	virtual FString Problem() const = 0;
	virtual void Tick() = 0;
	virtual FQuintPeer Me() const = 0;

	// Rooms. Creating and joining finish later: Room() becomes set, or Notice says what went wrong.
	virtual void Create(EQuintOpen Open) = 0;
	virtual void Join(uint64 Room) = 0;
	virtual void Leave() = 0;
	virtual bool IsBusy() const = 0;
	virtual uint64 Room() const = 0;
	virtual uint64 Owner() const = 0;
	virtual void Members(TArray<FQuintPeer>& Out) const = 0;
	/** What the owner shows in the room list, and who may join. */
	virtual void Describe(EQuintOpen Open, const TMap<FString, FString>& Tags) = 0;

	virtual void Search() = 0;
	TArray<FQuintListing> Rooms;
	bool bSearching = false;

	virtual void Friends(TArray<FQuintFriend>& Out) const = 0;
	virtual void Invite(uint64 Friend) = 0;

	virtual void Send(uint64 To, const TArray<uint8>& Bytes, bool bReliable) = 0;
	virtual void Receive(TFunctionRef<void(uint64 From, const TArray<uint8>& Bytes)> Handle) = 0;

	// Voice: compressed by the link that captures it and unpacked to 16-bit mono at VoiceRate by the one that receives it.
	static constexpr int32 VoiceRate = 24000;
	virtual void Talk(bool bOn) = 0;
	virtual bool Capture(TArray<uint8>& Out) = 0;
	virtual bool Unpack(const TArray<uint8>& Voice, TArray<int16>& Out) = 0;

	/** Something the player should read, cleared by whoever shows it. */
	FString Notice;
	/** An invitation, or a room picked in the Steam friends list. */
	struct FInvitation { uint64 Room = 0; FString From; bool bAccepted = false; } Invitation;
};
