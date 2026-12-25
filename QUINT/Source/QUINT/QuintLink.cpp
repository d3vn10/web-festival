#include "QuintLink.h"

#include "Common/UdpSocketBuilder.h"
#include "HAL/PlatformProcess.h"
#include "Misc/ConfigCacheIni.h"
#include "Misc/Paths.h"
#include "Serialization/MemoryReader.h"
#include "Serialization/MemoryWriter.h"
#include "SocketSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "steam/steam_api.h"
#include "steam/isteamnetworkingmessages.h"
THIRD_PARTY_INCLUDES_END

namespace
{
	/** Marks our rooms, so players of other games sharing the App ID never see them. Raise it when the messages change. */
	const char* const RoomTag = "quint_room";
	const char* const RoomVersion = "1";

	class FSteamLink final : public IQuintLink
	{
	public:
		FSteamLink() { Connect(); }
		virtual ~FSteamLink() override
		{
			if (!bReady) return;
			Leave();
			Talk(false);
			SteamFriends()->ClearRichPresence();
			SteamAPI_Shutdown();
		}

		virtual FString Problem() const override { return Trouble; }

		virtual void Tick() override
		{
			if (!bReady)
			{
				// Steam may be started after the game.
				if (FPlatformTime::Seconds() > RetryAt) Connect();
				return;
			}
			SteamAPI_RunCallbacks();
		}

		virtual FQuintPeer Me() const override
		{
			if (!bReady) return {};
			return { SteamUser()->GetSteamID().ConvertToUint64(), UTF8_TO_TCHAR(SteamFriends()->GetPersonaName()) };
		}

		virtual void Create(EQuintOpen Open) override
		{
			if (!bReady || bBusy) return;
			Leave();
			bBusy = true;
			OnCreated.Set(SteamMatchmaking()->CreateLobby(Type(Open), Seats), this, &FSteamLink::Created);
		}
		virtual void Join(uint64 Room) override
		{
			if (!bReady || bBusy) return;
			Leave();
			bBusy = true;
			OnJoined.Set(SteamMatchmaking()->JoinLobby(CSteamID(Room)), this, &FSteamLink::Joined);
		}
		virtual void Leave() override
		{
			if (!Lobby.IsValid()) return;
			TArray<FQuintPeer> Everyone;
			Members(Everyone);
			for (const FQuintPeer& Peer : Everyone)
			{
				SteamNetworkingIdentity Who;
				Who.SetSteamID(CSteamID(Peer.Id));
				SteamNetworkingMessages()->CloseSessionWithUser(Who);
			}
			SteamMatchmaking()->LeaveLobby(Lobby);
			SteamFriends()->ClearRichPresence();
			Lobby.Clear();
		}
		virtual bool IsBusy() const override { return bBusy; }
		virtual uint64 Room() const override { return Lobby.ConvertToUint64(); }
		virtual uint64 Owner() const override { return Lobby.IsValid() ? SteamMatchmaking()->GetLobbyOwner(Lobby).ConvertToUint64() : 0; }
		virtual void Members(TArray<FQuintPeer>& Out) const override
		{
			Out.Reset();
			if (!Lobby.IsValid()) return;
			for (int32 Index = 0; Index < SteamMatchmaking()->GetNumLobbyMembers(Lobby); ++Index)
			{
				const CSteamID Id = SteamMatchmaking()->GetLobbyMemberByIndex(Lobby, Index);
				Out.Add({ Id.ConvertToUint64(), UTF8_TO_TCHAR(SteamFriends()->GetFriendPersonaName(Id)) });
			}
		}
		virtual void Describe(EQuintOpen Open, const TMap<FString, FString>& Tags) override
		{
			if (!Lobby.IsValid()) return;
			SteamMatchmaking()->SetLobbyType(Lobby, Type(Open));
			SteamMatchmaking()->SetLobbyData(Lobby, RoomTag, RoomVersion);
			for (const auto& Tag : Tags) SteamMatchmaking()->SetLobbyData(Lobby, TCHAR_TO_UTF8(*Tag.Key), TCHAR_TO_UTF8(*Tag.Value));
		}

		virtual void Search() override
		{
			if (!bReady || bSearching) return;
			bSearching = true;
			ISteamMatchmaking* Matchmaking = SteamMatchmaking();
			Matchmaking->AddRequestLobbyListStringFilter(RoomTag, RoomVersion, k_ELobbyComparisonEqual);
			Matchmaking->AddRequestLobbyListDistanceFilter(k_ELobbyDistanceFilterWorldwide);
			Matchmaking->AddRequestLobbyListFilterSlotsAvailable(1);
			Matchmaking->AddRequestLobbyListResultCountFilter(50);
			OnListed.Set(Matchmaking->RequestLobbyList(), this, &FSteamLink::Listed);
		}

		virtual void Friends(TArray<FQuintFriend>& Out) const override
		{
			Out.Reset();
			if (!bReady) return;
			for (int32 Index = 0; Index < SteamFriends()->GetFriendCount(k_EFriendFlagImmediate); ++Index)
			{
				const CSteamID Id = SteamFriends()->GetFriendByIndex(Index, k_EFriendFlagImmediate);
				if (SteamFriends()->GetFriendPersonaState(Id) == k_EPersonaStateOffline) continue;
				FQuintFriend& Friend = Out.AddDefaulted_GetRef();
				Friend.Id = Id.ConvertToUint64();
				Friend.Name = UTF8_TO_TCHAR(SteamFriends()->GetFriendPersonaName(Id));
				// The presence key tells a QUINT room from another game using the same App ID.
				FriendGameInfo_t Game;
				const bool bHere = SteamFriends()->GetFriendGamePlayed(Id, &Game) && Game.m_gameID.AppID() == SteamUtils()->GetAppID();
				if (bHere && *SteamFriends()->GetFriendRichPresence(Id, RoomTag)) Friend.Room = Game.m_steamIDLobby.ConvertToUint64();
			}
			Out.Sort([](const FQuintFriend& A, const FQuintFriend& B) { return (A.Room != 0) != (B.Room != 0) ? A.Room != 0 : A.Name < B.Name; });
		}
		virtual void Invite(uint64 Friend) override
		{
			if (Lobby.IsValid() && !SteamMatchmaking()->InviteUserToLobby(Lobby, CSteamID(Friend))) Notice = TEXT("Steam could not send that invitation.");
		}

		virtual void Send(uint64 To, const TArray<uint8>& Bytes, bool bReliable) override
		{
			if (!Lobby.IsValid()) return;
			SteamNetworkingIdentity Who;
			Who.SetSteamID(CSteamID(To));
			const int Flags = (bReliable ? k_nSteamNetworkingSend_ReliableNoNagle : k_nSteamNetworkingSend_UnreliableNoNagle) | k_nSteamNetworkingSend_AutoRestartBrokenSession;
			SteamNetworkingMessages()->SendMessageToUser(Who, Bytes.GetData(), Bytes.Num(), Flags, 0);
		}
		virtual void Receive(TFunctionRef<void(uint64, const TArray<uint8>&)> Handle) override
		{
			if (!bReady) return;
			SteamNetworkingMessage_t* Batch[32];
			while (const int Count = SteamNetworkingMessages()->ReceiveMessagesOnChannel(0, Batch, 32))
			{
				if (Count < 0) break;
				for (int32 Index = 0; Index < Count; ++Index)
				{
					const TArray<uint8> Bytes(static_cast<const uint8*>(Batch[Index]->GetData()), Batch[Index]->GetSize());
					const uint64 From = Batch[Index]->m_identityPeer.GetSteamID64();
					Batch[Index]->Release();
					if (From && Lobby.IsValid()) Handle(From, Bytes);
				}
			}
		}

		virtual void Talk(bool bOn) override
		{
			if (!bReady || bTalking == bOn) return;
			bTalking = bOn;
			bOn ? SteamUser()->StartVoiceRecording() : SteamUser()->StopVoiceRecording();
			// Lowers the volume of a Steam friends call while this game is using the microphone.
			SteamFriends()->SetInGameVoiceSpeaking(SteamUser()->GetSteamID(), bOn);
		}
		virtual bool Capture(TArray<uint8>& Out) override
		{
			// Steam keeps recording for a moment after the key is let go, so keep reading until it runs dry.
			uint32 Size = 0;
			if (!bReady || SteamUser()->GetAvailableVoice(&Size) != k_EVoiceResultOK || !Size) return false;
			Out.SetNumUninitialized(Size);
			const bool bGot = SteamUser()->GetVoice(true, Out.GetData(), Size, &Size) == k_EVoiceResultOK && Size;
			Out.SetNum(bGot ? Size : 0);
			return bGot;
		}
		virtual bool Unpack(const TArray<uint8>& Voice, TArray<int16>& Out) override
		{
			uint32 Size = 0;
			Out.SetNumUninitialized(VoiceRate); // a second, far more than one packet holds
			if (!bReady || SteamUser()->DecompressVoice(Voice.GetData(), Voice.Num(), Out.GetData(), Out.Num() * sizeof(int16), &Size, VoiceRate) != k_EVoiceResultOK) Size = 0;
			Out.SetNum(Size / sizeof(int16));
			return Size > 0;
		}

	private:
		static ELobbyType Type(EQuintOpen Open) { return Open == EQuintOpen::Open ? k_ELobbyTypePublic : Open == EQuintOpen::Friends ? k_ELobbyTypeFriendsOnly : k_ELobbyTypePrivate; }

		void Connect()
		{
			RetryAt = FPlatformTime::Seconds() + 5;
			if (!Library)
			{
				Library = FPlatformProcess::GetDllHandle(*(FPaths::EngineDir() / TEXT("Binaries/ThirdParty/Steamworks") / STEAM_SDK_VER_PATH / TEXT("Win64/steam_api64.dll")));
			}
			if (!Library)
			{
				Trouble = TEXT("steam_api64.dll is missing from this copy of QUINT.");
				RetryAt = TNumericLimits<double>::Max();
				return;
			}
			// Steam sets these itself when it starts the game.
			FString AppId = TEXT("480");
			GConfig->GetString(TEXT("Quint"), TEXT("SteamAppId"), AppId, GGameIni);
			if (FPlatformMisc::GetEnvironmentVariable(TEXT("SteamAppId")).IsEmpty())
			{
				FPlatformMisc::SetEnvironmentVar(TEXT("SteamAppId"), *AppId);
				FPlatformMisc::SetEnvironmentVar(TEXT("SteamGameId"), *AppId);
			}
			if (!SteamAPI_IsSteamRunning())
			{
				Trouble = TEXT("Start Steam and sign in to play with others.");
				return;
			}
			SteamErrMsg Reason = {};
			if (SteamAPI_InitEx(&Reason) != k_ESteamAPIInitResult_OK)
			{
				Trouble = FString(TEXT("Steam did not connect. ")) + UTF8_TO_TCHAR(Reason);
				UE_LOG(LogTemp, Warning, TEXT("QUINT Steam: %s"), *Trouble);
				return;
			}
			bReady = true;
			Trouble.Reset();
			OnSessionCallback.Register(this, &FSteamLink::OnSession);
			OnInviteCallback.Register(this, &FSteamLink::OnInvite);
			OnPickedCallback.Register(this, &FSteamLink::OnPicked);
			SteamNetworkingUtils()->InitRelayNetworkAccess();
			UE_LOG(LogTemp, Display, TEXT("QUINT Steam connected, app %u"), SteamUtils()->GetAppID());

			// Steam starts the game with this when an invitation is accepted outside it.
			uint64 Room = 0;
			if (FParse::Value(FCommandLine::Get(), TEXT("+connect_lobby "), Room) && Room) Invitation = { Room, FString(), true };
		}

		void Enter(CSteamID Room)
		{
			Lobby = Room;
			SteamFriends()->SetRichPresence(RoomTag, RoomVersion);
		}
		void Created(LobbyCreated_t* Result, bool bFailed)
		{
			bBusy = false;
			if (bFailed || Result->m_eResult != k_EResultOK) Notice = TEXT("Steam could not create a room. Check your connection.");
			else Enter(CSteamID(Result->m_ulSteamIDLobby));
		}
		void Joined(LobbyEnter_t* Result, bool bFailed)
		{
			bBusy = false;
			const uint32 Answer = bFailed ? uint32(k_EChatRoomEnterResponseError) : Result->m_EChatRoomEnterResponse;
			const CSteamID Room = bFailed ? CSteamID() : CSteamID(Result->m_ulSteamIDLobby);
			if (Answer == k_EChatRoomEnterResponseSuccess)
			{
				if (!FCStringAnsi::Strcmp(SteamMatchmaking()->GetLobbyData(Room, RoomTag), RoomVersion)) { Enter(Room); return; }
				SteamMatchmaking()->LeaveLobby(Room);
				Notice = TEXT("That room belongs to a different version of QUINT.");
				return;
			}
			Notice = Answer == k_EChatRoomEnterResponseFull ? TEXT("That room is full.")
				: Answer == k_EChatRoomEnterResponseDoesntExist ? TEXT("That room has closed.")
				: Answer == k_EChatRoomEnterResponseNotAllowed ? TEXT("That room is private.") : TEXT("Could not join that room.");
		}
		void Listed(LobbyMatchList_t* Result, bool bFailed)
		{
			bSearching = false;
			Rooms.Reset();
			for (uint32 Index = 0; !bFailed && Index < Result->m_nLobbiesMatching; ++Index)
			{
				const CSteamID Id = SteamMatchmaking()->GetLobbyByIndex(Index);
				FQuintListing& Listing = Rooms.AddDefaulted_GetRef();
				Listing.Room = Id.ConvertToUint64();
				Listing.Players = SteamMatchmaking()->GetNumLobbyMembers(Id);
				Listing.Seats = SteamMatchmaking()->GetLobbyMemberLimit(Id);
				char Key[k_nMaxLobbyKeyLength], Value[512];
				for (int32 Tag = 0; Tag < SteamMatchmaking()->GetLobbyDataCount(Id); ++Tag)
				{
					if (SteamMatchmaking()->GetLobbyDataByIndex(Id, Tag, Key, sizeof(Key), Value, sizeof(Value))) Listing.Tags.Add(UTF8_TO_TCHAR(Key), UTF8_TO_TCHAR(Value));
				}
			}
		}

		// Registered by Connect. Any Steam call made before our library is loaded, even from a constructor,
		// would bind to whichever steam_api64.dll is on the PATH.
		STEAM_CALLBACK_MANUAL(FSteamLink, OnSession, SteamNetworkingMessagesSessionRequest_t, OnSessionCallback);
		STEAM_CALLBACK_MANUAL(FSteamLink, OnInvite, LobbyInvite_t, OnInviteCallback);
		STEAM_CALLBACK_MANUAL(FSteamLink, OnPicked, GameLobbyJoinRequested_t, OnPickedCallback);
		CCallResult<FSteamLink, LobbyCreated_t> OnCreated;
		CCallResult<FSteamLink, LobbyEnter_t> OnJoined;
		CCallResult<FSteamLink, LobbyMatchList_t> OnListed;

		static inline void* Library = nullptr;
		FString Trouble;
		CSteamID Lobby;
		double RetryAt = 0;
		bool bReady = false, bBusy = false, bTalking = false;
	};

	void FSteamLink::OnSession(SteamNetworkingMessagesSessionRequest_t* Request)
	{
		// Only people in the same room may talk to this game.
		TArray<FQuintPeer> Everyone;
		Members(Everyone);
		const uint64 From = Request->m_identityRemote.GetSteamID64();
		if (Everyone.ContainsByPredicate([=](const FQuintPeer& Peer) { return Peer.Id == From; })) SteamNetworkingMessages()->AcceptSessionWithUser(Request->m_identityRemote);
	}
	void FSteamLink::OnInvite(LobbyInvite_t* Invite)
	{
		if (CGameID(Invite->m_ulGameID).AppID() != SteamUtils()->GetAppID()) return;
		Invitation = { Invite->m_ulSteamIDLobby, UTF8_TO_TCHAR(SteamFriends()->GetFriendPersonaName(CSteamID(Invite->m_ulSteamIDUser))), false };
	}
	void FSteamLink::OnPicked(GameLobbyJoinRequested_t* Pick)
	{
		Invitation = { Pick->m_steamIDLobby.ConvertToUint64(), FString(), true };
	}

#if !UE_BUILD_SHIPPING
	/** Connects copies of the game on one PC over loopback UDP, for testing without several Steam accounts. */
	class FLocalLink final : public IQuintLink
	{
		static constexpr int32 FirstPort = 47610;
		struct FHello
		{
			uint64 Room = 0;
			double JoinedAt = 0, Heard = 0;
			FString Name;
			bool bListed = false;
			TMap<FString, FString> Tags;
			friend FArchive& operator<<(FArchive& Ar, FHello& H) { return Ar << H.Room << H.JoinedAt << H.Name << H.bListed << H.Tags; }
		};

	public:
		FLocalLink()
		{
			for (Port = FirstPort; Port < FirstPort + Seats && !Socket; ++Port)
			{
				Socket = FUdpSocketBuilder(TEXT("QuintLocal")).AsNonBlocking().BoundToAddress(FIPv4Address::InternalLoopback).BoundToPort(Port)
					.WithReceiveBufferSize(1 << 20).WithSendBufferSize(1 << 20);
			}
			--Port;
			Mine.Name = FString::Printf(TEXT("PLAYER %d"), Port - FirstPort + 1);
		}
		virtual ~FLocalLink() override
		{
			Leave();
			if (Socket) ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(Socket);
		}
		virtual FString Problem() const override { return Socket ? FString() : FString(TEXT("No free local port.")); }
		virtual void Tick() override
		{
			const double Now = FPlatformTime::Seconds();
			uint32 Waiting = 0;
			while (Socket && Socket->HasPendingData(Waiting))
			{
				TArray<uint8> Bytes;
				Bytes.SetNumUninitialized(65536);
				int32 Read = 0;
				const TSharedRef<FInternetAddr> Address = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->CreateInternetAddr();
				if (!Socket->RecvFrom(Bytes.GetData(), Bytes.Num(), Read, *Address) || Read < 1) break;
				Bytes.SetNum(Read);
				const uint64 From = Address->GetPort();
				if (Bytes.Pop() == 1) { Inbox.Emplace(From, MoveTemp(Bytes)); continue; }
				FMemoryReader Reader(Bytes);
				FHello Hello;
				Reader << Hello;
				Hello.Heard = Now;
				Others.Add(From, Hello);
			}
			for (auto It = Others.CreateIterator(); It; ++It) if (Now - It.Value().Heard > 3) It.RemoveCurrent();
			if (Now > HelloAt) Greet();
		}
		virtual FQuintPeer Me() const override { return { uint64(Port), Mine.Name }; }
		virtual void Create(EQuintOpen Open) override
		{
			Mine.Room = Port;
			Mine.JoinedAt = FPlatformTime::Seconds();
			Mine.bListed = Open == EQuintOpen::Open;
			Greet();
		}
		virtual void Join(uint64 Room) override
		{
			bool bOpen = false;
			for (const auto& Other : Others) bOpen |= Other.Value.Room == Room;
			if (!bOpen) { Notice = TEXT("That room has closed."); return; }
			Mine.Room = Room;
			Mine.JoinedAt = FPlatformTime::Seconds();
			Mine.bListed = false;
			Greet();
		}
		virtual void Leave() override { if (Mine.Room) { Mine.Room = 0; Mine.Tags.Reset(); Greet(); } }
		virtual bool IsBusy() const override { return false; }
		virtual uint64 Room() const override { return Mine.Room; }
		virtual uint64 Owner() const override
		{
			uint64 First = Mine.Room ? Port : 0;
			double At = Mine.JoinedAt;
			for (const auto& Other : Others) if (Mine.Room && Other.Value.Room == Mine.Room && Other.Value.JoinedAt < At) { First = Other.Key; At = Other.Value.JoinedAt; }
			return First;
		}
		virtual void Members(TArray<FQuintPeer>& Out) const override
		{
			Out.Reset();
			if (!Mine.Room) return;
			Out.Add(Me());
			for (const auto& Other : Others) if (Other.Value.Room == Mine.Room) Out.Add({ Other.Key, Other.Value.Name });
		}
		virtual void Describe(EQuintOpen Open, const TMap<FString, FString>& Tags) override
		{
			Mine.bListed = Open == EQuintOpen::Open;
			Mine.Tags = Tags;
			Greet();
		}
		virtual void Search() override
		{
			Rooms.Reset();
			for (const auto& Other : Others)
			{
				if (!Other.Value.bListed) continue;
				FQuintListing& Listing = Rooms.AddDefaulted_GetRef();
				Listing.Room = Other.Value.Room;
				Listing.Tags = Other.Value.Tags;
				Listing.Seats = Seats;
				for (const auto& Member : Others) Listing.Players += Member.Value.Room == Listing.Room;
			}
		}
		virtual void Friends(TArray<FQuintFriend>& Out) const override
		{
			Out.Reset();
			for (const auto& Other : Others) Out.Add({ Other.Key, Other.Value.Name, Other.Value.Room });
		}
		virtual void Invite(uint64) override {}
		virtual void Send(uint64 To, const TArray<uint8>& Bytes, bool) override { Post(To, Bytes, 1); }
		virtual void Receive(TFunctionRef<void(uint64, const TArray<uint8>&)> Handle) override
		{
			const TArray<TPair<uint64, TArray<uint8>>> Mail = MoveTemp(Inbox);
			Inbox.Reset();
			for (const auto& Letter : Mail) if (Mine.Room) Handle(Letter.Key, Letter.Value);
		}
		// Voice is a test tone, so the whole path can be exercised without microphones.
		virtual void Talk(bool bOn) override { ToneAt = bOn ? (ToneAt > 0 ? ToneAt : FPlatformTime::Seconds()) : 0; }
		virtual bool Capture(TArray<uint8>& Out) override
		{
			if (ToneAt <= 0) return false;
			const int32 Samples = FMath::Min(4800, int32((FPlatformTime::Seconds() - ToneAt) * VoiceRate));
			if (Samples < 480) return false;
			ToneAt += double(Samples) / VoiceRate;
			TArray<int16> Tone;
			for (int32 Index = 0; Index < Samples; ++Index) Tone.Add(int16(6000 * FMath::Sin(UE_TWO_PI * 330 * Phase++ / VoiceRate)));
			Out = TArray<uint8>(reinterpret_cast<const uint8*>(Tone.GetData()), Tone.Num() * 2);
			return true;
		}
		virtual bool Unpack(const TArray<uint8>& Voice, TArray<int16>& Out) override
		{
			Out = TArray<int16>(reinterpret_cast<const int16*>(Voice.GetData()), Voice.Num() / 2);
			return Out.Num() > 0;
		}

	private:
		void Greet()
		{
			HelloAt = FPlatformTime::Seconds() + 0.25;
			TArray<uint8> Bytes;
			FMemoryWriter Writer(Bytes);
			Writer << Mine;
			for (int32 Index = 0; Index < Seats; ++Index) if (FirstPort + Index != Port) Post(FirstPort + Index, Bytes, 0);
		}
		void Post(uint64 To, TArray<uint8> Bytes, uint8 Kind)
		{
			if (!Socket) return;
			Bytes.Add(Kind);
			const TSharedRef<FInternetAddr> Address = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->CreateInternetAddr();
			Address->SetIp(FIPv4Address::InternalLoopback.Value);
			Address->SetPort(int32(To));
			int32 Sent = 0;
			Socket->SendTo(Bytes.GetData(), Bytes.Num(), Sent, *Address);
		}

		FSocket* Socket = nullptr;
		int32 Port = 0;
		FHello Mine;
		TMap<uint64, FHello> Others;
		TArray<TPair<uint64, TArray<uint8>>> Inbox;
		double HelloAt = 0, ToneAt = 0;
		int64 Phase = 0;
	};
#endif
}

TUniquePtr<IQuintLink> IQuintLink::Make()
{
#if !UE_BUILD_SHIPPING
	if (FParse::Param(FCommandLine::Get(), TEXT("QuintLocal")) || (GIsAutomationTesting && !FParse::Param(FCommandLine::Get(), TEXT("QuintSteam")))) return MakeUnique<FLocalLink>();
#endif
	return MakeUnique<FSteamLink>();
}
