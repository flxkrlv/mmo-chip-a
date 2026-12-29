* 07 - NPN BJT current mirror
.model npnq npn bf=100 is=1e-14 vaf=50
V1 vdd 0 5
Rref vdd base 20k
Q1 base base 0 npnq
Q2 out base 0 npnq
Rload vdd out 2k
.op
.end
