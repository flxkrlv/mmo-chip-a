* 30-section ladder with taps
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 30
R0 VDD s0 1k
R1 s0 s1 1k
R2 s1 s2 1k
R3 s2 s3 1k
R4 s3 s4 1k
R5 s4 s5 1k
R6 s5 s6 1k
R7 s6 s7 1k
R8 s7 s8 1k
R9 s8 s9 1k
R10 s9 s10 1k
R11 s10 s11 1k
R12 s11 s12 1k
R13 s12 s13 1k
R14 s13 s14 1k
R15 s14 s15 1k
R16 s15 s16 1k
R17 s16 s17 1k
R18 s17 s18 1k
R19 s18 s19 1k
R20 s19 s20 1k
R21 s20 s21 1k
R22 s21 s22 1k
R23 s22 s23 1k
R24 s23 s24 1k
R25 s24 s25 1k
R26 s25 s26 1k
R27 s26 s27 1k
R28 s27 s28 1k
R29 s28 s29 1k
R30 s29 0 1k
Rtap3 s3 t3 100k
Rg3 t3 0 100k
Rtap6 s6 t6 100k
Rg6 t6 0 100k
Rtap9 s9 t9 100k
Rg9 t9 0 100k
Rtap12 s12 t12 100k
Rg12 t12 0 100k
Rtap15 s15 t15 100k
Rg15 t15 0 100k
Rtap18 s18 t18 100k
Rg18 t18 0 100k
Rtap21 s21 t21 100k
Rg21 t21 0 100k
Rtap24 s24 t24 100k
Rg24 t24 0 100k
.op
.end
