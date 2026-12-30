* Bandgap core with startup and output buffer
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 3.3
V2 vbias2 0 1.0
V3 vcas 0 1.6
M1 n1 n1 VDD VDD pch w=20u l=1u
M2 n2 n1 VDD VDD pch w=20u l=1u
M3 n3 n1 VDD VDD pch w=20u l=1u
Q1 n1 n1 0 npn
Q2 n3 n3 0 npn
R1 n3 vref 10k
R2 vref 0 40k
Mstart n1 start 0 0 nch w=4u l=1u
Rstart VDD start 100k
M4 e1 n1 0 0 nch w=20u l=1u
M5 e2 n2 0 0 nch w=20u l=1u
M6 e1 e1 VDD VDD pch w=20u l=1u
M7 e2 e1 VDD VDD pch w=20u l=1u
M8 e2 e2 0 0 nch w=20u l=1u
M9 e1 e2 0 0 nch w=20u l=1u
Mbuf out vref VDD VDD pch w=40u l=1u
Mcs out vbias2 0 0 nch w=20u l=1u
Rload out 0 10k
Maux aux vref VDD VDD pch w=20u l=1u
Raux aux 0 50k
.op
.end
