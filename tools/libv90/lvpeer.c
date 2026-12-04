/* SPDX-License-Identifier: GPL-2.0-or-later
 * tools/libv90/lvpeer.c — DEVELOPMENT ONLY: libv90modem's ANSWERING modem (the
 * digital, server end of V.90) behind a pipe, for tools/tests/lv-v90.js. Netstalgia's
 * nsdiald runs this library, so this is the far end our calling modem meets there.
 * Nothing shipped builds or loads it.
 *
 *   lvpeer [-o] [-a] [-m v90,v34,v32bis,v22,v21] [-l dBm0] [-u BPS] [-b BYTES] [-r SECS]
 *
 * Lockstep, 20 ms a block: read 160 G.711 codewords heard, write 160 sent. V.42 on.
 * -o calls instead, as V.90's ANALOGUE modem (it hears the codewords decoded, as
 * its codec would hand them over). Once connected it sends a greeting and echoes
 * what it receives; with -b it sends that many bytes of xorshift32 (seed 1, the low
 * byte of each step, as tools/bridge's bmpeer --bulk) instead, and echoes nothing.
 * -r asks for a retrain (v90m_retrain) SECS after CONNECT.
 * One JSON line on stderr per event: connected, rates, ec, data (hex), retrain,
 * stopped/moving (data mode lost and back), end, and at
 * EOF status (V.22bis retrains; V.32bis renegotiations, retrains and rate). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "v90modem.h"
/* Diagnosis only: the library's own internal state at the end of a call, through
 * a mirror of api/v90modem.c's struct v90m (development tool; read, never written). */
#include "modem/answer.h"
#include "modem/orig.h"
struct v90m_mirror {
    v90m_cfg cfg; int owned;
    int was_connected, was_moving, was_ended, was_mod, was_tx, was_rx;
    unsigned renegotiations;
    union { answer_t a; orig_t o; } u;
};

#define BLOCK 160

static v90m_ec_t *ec;
static int ec_tx(void *u) { (void)u; return v90m_ec_tx_bit(ec); }
static void ec_rx(void *u, int b) { (void)u; v90m_ec_rx_bit(ec, b); }
static const char *const conn_name[] = { "none", "V21", "V22", "V22bis", "V90", "V34", "V32bis", "V92", "Bell103", "Bell212A", "X2", "K56flex" };

static v90m_t *m;
static v90m_ec_cfg ecc;
static int connected, ended;
static void on_event(void *u, v90m_event ev)
{
    v90m_state st; (void)u;
    v90m_get_state(m, &st);
    if (ev == V90M_EV_CONNECTED) { v90m_ec_reset(ec, &ecc); connected = 1; }   /* V.42 detection starts at CONNECT */
    if (ev == V90M_EV_CONNECTED || ev == V90M_EV_RATES)
        fprintf(stderr, "{\"ev\":\"%s\",\"mod\":\"%s\",\"tx\":%d,\"rx\":%d,\"v8\":%d}\n",
                ev == V90M_EV_CONNECTED ? "connected" : "rates", conn_name[st.modulation], st.tx_bps, st.rx_bps, st.used_v8);
    else if (ev == V90M_EV_DATA_STOPPED) { v90m_ec_line_stopped(ec); fprintf(stderr, "{\"ev\":\"stopped\"}\n"); }
    else if (ev == V90M_EV_DATA_MOVING) { v90m_ec_line_restored(ec); fprintf(stderr, "{\"ev\":\"moving\"}\n"); }
    else if (ev == V90M_EV_ENDED && (ended = 1)) {
        const struct v90m_mirror *mm = (const struct v90m_mirror *)m;
        if (mm->cfg.role == V90M_ROLE_ORIGINATE)
            fprintf(stderr, "{\"ev\":\"end\",\"end\":%d,\"v90a_state\":%d,\"v90a_error\":%d,\"p2_state\":%d,\"p2_error\":%d}\n",
                    (int)st.end, (int)mm->u.o.v90.state, mm->u.o.v90.error, (int)mm->u.o.v90.p2.state, mm->u.o.v90.p2.error);
        else fprintf(stderr, "{\"ev\":\"end\",\"end\":%d}\n", (int)st.end);
    }
    fflush(stderr);
}

static int level_rms(int dbm0)
{
    int32_t v = 15770;
    for (; dbm0 < 0; dbm0++) v = (v * 29205 + 16384) >> 15;
    return (int)v;
}

int main(int argc, char **argv)
{
    v90m_cfg c; int err, i, ecstate = -1, greeted = 0;
    unsigned mods = V90M_MOD_V90 | V90M_MOD_V34 | V90M_MOD_V32BIS | V90M_MOD_V22 | V90M_MOD_V21;
    int alaw = 0, dbm0 = -12, up = 33600, orig = 0, rt_blocks = -1, since = 0;
    long bulk = 0, bulk_sent = 0; uint32_t xs = 1;
    for (i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-a")) alaw = 1;
        else if (!strcmp(argv[i], "-o")) orig = 1;
        else if (!strcmp(argv[i], "-b") && i + 1 < argc) bulk = atol(argv[++i]);
        else if (!strcmp(argv[i], "-l") && i + 1 < argc) dbm0 = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-u") && i + 1 < argc) up = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-r") && i + 1 < argc) rt_blocks = (int)(atof(argv[++i]) * 50);
        else if (!strcmp(argv[i], "-m") && i + 1 < argc) {
            const char *s = argv[++i]; mods = 0;
            if (strstr(s, "v90")) mods |= V90M_MOD_V90;
            if (strstr(s, "v34")) mods |= V90M_MOD_V34;
            if (strstr(s, "v32bis")) mods |= V90M_MOD_V32BIS;
            if (strstr(s, "v22")) mods |= V90M_MOD_V22;
            if (strstr(s, "v21")) mods |= V90M_MOD_V21;
        } else { fprintf(stderr, "usage: lvpeer [-a] [-m list] [-l dBm0] [-u bps]\n"); return 2; }
    }
    v90m_ec_cfg_default(&ecc, orig);
    ecc.fallback = 1;
    if (!(ec = v90m_ec_create(&ecc, &err))) { fprintf(stderr, "ec_create %d\n", err); return 1; }
    v90m_cfg_default(&c);
    c.role = orig ? V90M_ROLE_ORIGINATE : V90M_ROLE_ANSWER; c.modulations = mods; c.alaw = alaw;
    c.tx_level = level_rms(dbm0); c.max_down_bps = 56000; c.max_up_bps = up;
    c.getbit = ec_tx; c.putbit = ec_rx; c.on_event = on_event;
    if (!(m = v90m_create(&c, &err))) { fprintf(stderr, "v90m_create %d\n", err); return 1; }

    uint8_t rx[BLOCK], tx[BLOCK], buf[512];
    for (;;) {
        size_t got = 0;
        while (got < BLOCK) { ssize_t r = read(0, rx + got, BLOCK - got); if (r <= 0) goto done; got += (size_t)r; }
        if (orig) {
            int16_t lin[BLOCK];
            for (int k = 0; k < BLOCK; k++) lin[k] = v90m_g711_decode(alaw, rx[k]);
            v90m_process_lin_rx(m, lin, tx, BLOCK);
        } else v90m_process_g711(m, rx, tx, BLOCK);
        if (connected) v90m_ec_tick(ec, 20);
        if (connected && rt_blocks >= 0 && ++since == rt_blocks) {
            fprintf(stderr, "{\"ev\":\"retrain\",\"ok\":%d}\n", v90m_retrain(m) == V90M_OK); fflush(stderr);
        }
        if (orig && getenv("LV_TRACE")) {               /* diagnosis: the analogue modem's state, each change */
            static int lst = -1, lerr = -1, lp2 = -1;
            const struct v90m_mirror *mm = (const struct v90m_mirror *)m;
            if (mm->u.o.v90.state != lst || mm->u.o.v90.error != lerr || (int)mm->u.o.v90.p2.state != lp2) {
                lst = mm->u.o.v90.state; lerr = mm->u.o.v90.error; lp2 = (int)mm->u.o.v90.p2.state;
                fprintf(stderr, "{\"ev\":\"trace\",\"v90a_state\":%d,\"v90a_error\":%d,\"p2_state\":%d}\n", lst, lerr, lp2); fflush(stderr);
            }
        }
        int s = v90m_ec_state(ec);
        if (s != ecstate) {
            v90m_ec_status es; v90m_ec_get_status(ec, &es);
            fprintf(stderr, "{\"ev\":\"ec\",\"state\":%d,\"comp\":%d}\n", s, es.comp_alg); fflush(stderr);
            ecstate = s;
        }
        if (!greeted && (s == V90M_EC_CONNECTED || s == V90M_EC_ASYNC)) {
            static const char hi[] = "LIBV90 SAYS HI\r\n";
            if (!bulk) v90m_ec_write(ec, (const uint8_t *)hi, sizeof hi - 1);
            greeted = 1;
        }
        while (greeted && bulk_sent < bulk) {            /* as much as the endpoint takes */
            uint8_t chunk[256]; size_t k, want = (size_t)(bulk - bulk_sent) < sizeof chunk ? (size_t)(bulk - bulk_sent) : sizeof chunk;
            uint32_t save = xs;
            for (k = 0; k < want; k++) { xs ^= xs << 13; xs ^= xs >> 17; xs ^= xs << 5; chunk[k] = (uint8_t)xs; }
            size_t took = v90m_ec_write(ec, chunk, want);
            if (took < want) {                           /* rewind the generator past what was not taken */
                xs = save; for (k = 0; k < took; k++) { xs ^= xs << 13; xs ^= xs >> 17; xs ^= xs << 5; }
            }
            bulk_sent += (long)took;
            if (took < want) break;
        }
        size_t n = v90m_ec_read(ec, buf, sizeof buf);
        if (n) {
            fprintf(stderr, "{\"ev\":\"data\",\"hex\":\"");
            for (size_t k = 0; k < n; k++) fprintf(stderr, "%02x", buf[k]);
            fprintf(stderr, "\"}\n"); fflush(stderr);
            if (!bulk) v90m_ec_write(ec, buf, n);
        }
        size_t w = 0;
        while (w < BLOCK) { ssize_t r = write(1, tx + w, BLOCK - w); if (r <= 0) goto done; w += (size_t)r; }
        if (ended) break;
    }
done:
    {   /* V.22bis retrains (6.4) completed, either end's; the answerer's status does not count them.
         * V.32bis (call mode): renegotiations the far end began (8.2), retrains begun, the rate */
        const struct v90m_mirror *mm = (const struct v90m_mirror *)m;
        fprintf(stderr, "{\"ev\":\"status\",\"v22_retrains\":%d,\"v32_renegs\":%d,\"v32_retrains\":%d,\"v32_bps\":%d}\n",
                orig ? mm->u.o.v22.retrains : mm->u.a.v22.retrains, orig ? mm->u.o.v32.renegotiations : 0,
                orig ? mm->u.o.v32.retrains : 0, orig ? mm->u.o.v32.bitrate : 0); fflush(stderr);
    }
    v90m_destroy(m); v90m_ec_destroy(ec);
    return 0;
}
