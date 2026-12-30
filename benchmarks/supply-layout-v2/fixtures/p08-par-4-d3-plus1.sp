* 4 parallel identical 3-high resistive branches
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
R0_0 VDD n0_0 1k
R0_1 n0_0 n0_1 1k
R0_2 n0_1 0 1k
R1_0 VDD n1_0 1k
R1_1 n1_0 n1_1 1k
R1_2 n1_1 0 1k
R2_0 VDD n2_0 1k
R2_1 n2_0 n2_1 1k
R2_2 n2_1 0 1k
R3_0 VDD n3_0 1k
R3_1 n3_0 n3_1 1k
R3_2 n3_1 0 1k
Dextra n0_2 0 dmod
.op
.end
