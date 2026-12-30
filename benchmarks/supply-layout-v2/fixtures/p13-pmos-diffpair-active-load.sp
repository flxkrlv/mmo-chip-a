* PMOS differential pair with NMOS active load and PMOS tail
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inn 0 2.4
V3 inp 0 2.6
V4 vbiasn 0 1.0
V5 vbiasp 0 4.0
M3 tail vbiasp VDD VDD pch w=80u l=1u
M1 d1 inp tail VDD pch w=60u l=1u
M2 d2 inn tail VDD pch w=60u l=1u
M4 d1 d1 0 0 nch w=40u l=1u
M5 d2 d1 0 0 nch w=40u l=1u
Rload d2 0 100k
.op
.end
