* Bandgap core with startup
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 3.3
M1 p1 p1 VDD VDD pch w=40u l=2u
M2 p2 p1 VDD VDD pch w=40u l=2u
M3 p3 p1 VDD VDD pch w=40u l=2u
Q1 n1 n1 0 npn
Q2 n2 n1 0 npn
R1 p2 n1 10k
R2 p3 n2 10k
R3 p3 Vref 20k
R4 Vref 0 10k
Mstart p1 start 0 0 nch w=4u l=4u
Rstart VDD start 500k
Ccomp p1 0 1p
.op
.end
