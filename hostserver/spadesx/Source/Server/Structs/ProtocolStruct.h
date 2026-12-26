#ifndef PROTOCOLSTRUCT_H
#define PROTOCOLSTRUCT_H

#include <Server/Structs/GamemodeStruct.h>
#include <Util/Types.h>

typedef struct protocol
{
    uint8_t num_users;
    uint8_t num_team_users[256];
    //
    uint8_t num_players;
    uint8_t max_players;
    //
    color_t         color_fog;
    color_t         color_team[4];   // (4: the browser host's 3 and 4 team games)
    char            name_team[4][11];
    gamemode_t      current_gamemode;
    gamemode_vars_t gamemode;
    // respawn area
    quad3d_t spawns[4];
    uint32_t input_flags;
} protocol_t;

#endif
