* 12 - Amplifier with negative supply
* NPN common-emitter stage biased between +1.8 V and -1.8 V.
.model npnq npn bf=100 is=1e-14 vaf=50
V1 vdd 0 1.8
V2 vss 0 -1.8
R1 0 b 10k
R2 b vss 10k
Q1 out b e npnq
Re e vss 1k
Rc vdd out 2k
.op
.end
