#ifndef GAMEMODESTRUCT_H
#define GAMEMODESTRUCT_H

#include <Util/Enums.h>
#include <Util/Types.h>

typedef struct gamemode_vars
{
    uint8_t      score[4];   // (4: room for the browser host's 3 and 4 team games)
    uint8_t      score_limit;
    intel_flag_t intel_flags;
    vector3f_t   intel[4];
    vector3f_t   base[4];
    uint8_t      player_intel_team[4];
    uint8_t      intel_held[4];
    // water damage
    uint8_t      water_damage_enabled;
    uint8_t      water_damage;
} gamemode_vars_t;

#endif
