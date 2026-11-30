// SPDX-License-Identifier: GPL-3.0-or-later
// Development aid: BinModem's data-mode mean energy per rate (grid_scale²), to
// compare with V34Mapper.meanEnergy. Not a vector; prints a table.
use datapump::v32::Mode;
use datapump::v34::data::{Encoder, Params};
use datapump::v34::frame::Framing;
use datapump::v34::info::SymbolRate;
use datapump::v34::trellis::Code;
fn main() {
    for (sr, name, rates) in [(SymbolRate::S3429, "3429", (4_800u32..=33_600).step_by(2400).collect::<Vec<_>>()),
                              (SymbolRate::S3200, "3200", (4_800..=31_200).step_by(2400).collect()),
                              (SymbolRate::S2400, "2400", (2_400..=21_600).step_by(2400).collect())] {
        for r in rates {
            let framing = Framing::new(sr, r, false, false).unwrap();
            let e = Encoder::new(Params { framing, code: Code::States16, nonlinear: false, precoding: [(0, 0); 3], mode: Mode::Call });
            let g = e.grid_scale();
            println!("{r}/{name} {:.2}", g * g);
        }
    }
}
