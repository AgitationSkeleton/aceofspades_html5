#include <Server/Server.h>
#include <Util/Checks/PlayerChecks.h>
#include <Util/Enums.h>
#include <Util/Uthash.h>

void send_world_update(server_t* server, player_t* player)
{
    if (server->protocol.num_players == 0) {
        return;
    }
    ENetPacket* packet = enet_packet_create(NULL, 1 + (32 * 24), 0);
    stream_t    stream = {packet->data, packet->dataLength, 0};
    stream_write_u8(&stream, PACKET_TYPE_WORLD_UPDATE);

    player_t* connected_player;
    for (uint8_t player_id = 0; player_id < server->protocol.max_players; ++player_id) {
        HASH_FIND(hh, server->players, &player_id, sizeof(player_id), connected_player);
#ifdef __EMSCRIPTEN__ // AOS_EXTRAS: every player's place, as vanilla servers send it. Players over
        // 132 blocks away went out as (0, 0, 0): clients drew them in the map's corner ("the void")
        // and left teammates off the minimap; a spectating dead player saw bots floating there.
        if ((connected_player != NULL && connected_player->state != STATE_DISCONNECTED) &&
            connected_player->is_invisible == 0)
#else
        if ((connected_player != NULL && connected_player->state != STATE_DISCONNECTED) &&
            player_to_player_visibile(player, connected_player) && connected_player->is_invisible == 0)
#endif
        {
            stream_write_vector3f(&stream, connected_player->movement.position);
            stream_write_vector3f(&stream, connected_player->movement.forward_orientation);
        } else {
            vector3f_t empty = {0};
            vector3f_t orientation = {1.0f, 0.0f, 0.0f};
            stream_write_vector3f(&stream, empty);
            stream_write_vector3f(&stream, orientation);
        }
    }
    if (enet_peer_send(player->peer, 0, packet) != 0) {
        enet_packet_destroy(packet);
    }
}
