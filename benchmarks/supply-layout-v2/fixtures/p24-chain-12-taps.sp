* 12-device resistive chain with taps
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
R1 VDD n1 1k
R2 n1 n2 1k
R3 n2 n3 1k
R4 n3 n4 1k
R5 n4 n5 1k
R6 n5 n6 1k
R7 n6 n7 1k
R8 n7 n8 1k
R9 n8 n9 1k
R10 n9 n10 1k
R11 n10 n11 1k
R12 n11 0 1k
Rtap3 n3 tap3 100k
Rgtap3 tap3 0 100k
Rtap9 n9 tap9 100k
Rgtap9 tap9 0 100k
.op
.end
