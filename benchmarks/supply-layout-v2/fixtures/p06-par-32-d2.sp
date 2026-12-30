* 32 parallel identical 2-high resistive branches
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
R0_0 VDD n0_0 1k
R0_1 n0_0 0 1k
R1_0 VDD n1_0 1k
R1_1 n1_0 0 1k
R2_0 VDD n2_0 1k
R2_1 n2_0 0 1k
R3_0 VDD n3_0 1k
R3_1 n3_0 0 1k
R4_0 VDD n4_0 1k
R4_1 n4_0 0 1k
R5_0 VDD n5_0 1k
R5_1 n5_0 0 1k
R6_0 VDD n6_0 1k
R6_1 n6_0 0 1k
R7_0 VDD n7_0 1k
R7_1 n7_0 0 1k
R8_0 VDD n8_0 1k
R8_1 n8_0 0 1k
R9_0 VDD n9_0 1k
R9_1 n9_0 0 1k
R10_0 VDD n10_0 1k
R10_1 n10_0 0 1k
R11_0 VDD n11_0 1k
R11_1 n11_0 0 1k
R12_0 VDD n12_0 1k
R12_1 n12_0 0 1k
R13_0 VDD n13_0 1k
R13_1 n13_0 0 1k
R14_0 VDD n14_0 1k
R14_1 n14_0 0 1k
R15_0 VDD n15_0 1k
R15_1 n15_0 0 1k
R16_0 VDD n16_0 1k
R16_1 n16_0 0 1k
R17_0 VDD n17_0 1k
R17_1 n17_0 0 1k
R18_0 VDD n18_0 1k
R18_1 n18_0 0 1k
R19_0 VDD n19_0 1k
R19_1 n19_0 0 1k
R20_0 VDD n20_0 1k
R20_1 n20_0 0 1k
R21_0 VDD n21_0 1k
R21_1 n21_0 0 1k
R22_0 VDD n22_0 1k
R22_1 n22_0 0 1k
R23_0 VDD n23_0 1k
R23_1 n23_0 0 1k
R24_0 VDD n24_0 1k
R24_1 n24_0 0 1k
R25_0 VDD n25_0 1k
R25_1 n25_0 0 1k
R26_0 VDD n26_0 1k
R26_1 n26_0 0 1k
R27_0 VDD n27_0 1k
R27_1 n27_0 0 1k
R28_0 VDD n28_0 1k
R28_1 n28_0 0 1k
R29_0 VDD n29_0 1k
R29_1 n29_0 0 1k
R30_0 VDD n30_0 1k
R30_1 n30_0 0 1k
R31_0 VDD n31_0 1k
R31_1 n31_0 0 1k
.op
.end
