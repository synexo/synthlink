// SPDX-License-Identifier: GPL-3.0-or-later
//
// Generates tools/tests/vectors/bm-v34-encoder-features.json: BinModem's V.34
// data-mode encoder with what a far end's MP may ask of our transmitter (§9.6,
// §9.7, Table 10's expanded column): the 32- and 64-state trellis codes, the
// non-linear encoder, expanded shaping and precoding. The precoder taps are two a
// real Conexant sent in its MP Type 1. Points are in grid units, to six decimals
// (precoding and the non-linear encoder take them off the grid). Regenerate with
//   cargo run --release --manifest-path tools/bridge/Cargo.toml --example v34_encoder_features > tools/tests/vectors/bm-v34-encoder-features.json
// and READ the diff: a changed vector is a change of reference, not a fix.
use datapump::v32::Mode;
use datapump::v34::data::{Encoder, Params};
use datapump::v34::frame::Framing;
use datapump::v34::info::SymbolRate;
use datapump::v34::trellis::Code;

const SYMBOLS: usize = 1200;

fn main() {
    let rates = [(33_600u32, SymbolRate::S3429, "33600/3429"), (28_800, SymbolRate::S3200, "28800/3200"), (21_600, SymbolRate::S3429, "21600/3429")];
    let codes = [(Code::States16, 16), (Code::States32, 32), (Code::States64, 64)];
    let pre: [(&str, [(i16, i16); 3]); 3] = [
        ("none", [(0, 0); 3]),
        ("conexant1", [(1412, -80), (-1378, 579), (1296, -1107)]),
        ("conexant2", [(-1612, 2502), (-8017, 1605), (-12515, 2063)]),
    ];
    let mut out = Vec::new();
    for (rate, sr, name) in rates {
        for (code, states) in codes {
            for nonlinear in [false, true] {
                for expanded in [false, true] {
                    for (pname, h) in pre {
                        // Not every combination: all codes plain, and every feature on its own and
                        // together at 32 states (the Conexant's choice).
                        let features = nonlinear as u8 + expanded as u8 + (pname != "none") as u8;
                        if states != 32 && features > 0 { continue; }
                        let framing = Framing::new(sr, rate, false, expanded).unwrap();
                        let mut e = Encoder::new(Params { framing, code, nonlinear, precoding: h.map(|(a, b)| (a, b)), mode: Mode::Call });
                        let g = e.grid_scale();
                        let mut x: u32 = 0x2545_f491;
                        let mut src = move || { x ^= x << 13; x ^= x >> 17; x ^= x << 5; x & 1 == 1 };
                        let pts: Vec<String> = (0..SYMBOLS).map(|_| {
                            let s = e.next_symbol(&mut src);
                            format!("[{:.6},{:.6}]", s.re * g, s.im * g)
                        }).collect();
                        out.push(format!("  {{\"config\":\"{name}\",\"code\":{states},\"nonlinear\":{nonlinear},\"expanded\":{expanded},\"precoding\":\"{pname}\",\"h\":[{}],\"m\":{},\"points\":[{}]}}",
                            h.iter().map(|(a, b)| format!("[{a},{b}]")).collect::<Vec<_>>().join(","), framing.m, pts.join(",")));
                    }
                }
            }
        }
    }
    println!("{{\n \"source\":\"BinModem datapump v34::data::Encoder, rev 623f935e28fe6de3a8a4f41492feb46e1bb86c3a\",\n \"seed\":\"0x2545f491\",\n \"scrambler\":\"call\",\n \"cases\":[\n{}\n ]\n}}", out.join(",\n"));
}
