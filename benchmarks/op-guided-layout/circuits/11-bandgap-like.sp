* 11 - Bandgap-like reference
* PTAT delta-Vbe from two NPN models with 8x IS ratio feeding a resistor divider.
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npnq npn bf=100 is=1e-14 vaf=50
.model npnq8 npn bf=100 is=8e-14 vaf=50
V1 vdd 0 3.3
M1 n1 n1 vdd vdd pch w=10u l=1u
M2 n2 n1 vdd vdd pch w=10u l=1u
M3 n3 n1 vdd vdd pch w=10u l=1u
Q1 n2 n2 0 npnq
Q2 n3 n3 0 npnq8
R1 n3 vref 10k
R2 vref 0 40k
.op
.end
