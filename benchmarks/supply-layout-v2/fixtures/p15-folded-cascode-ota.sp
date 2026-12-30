* Folded cascode OTA
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inp 0 2.5
V3 inn 0 2.5
V4 vbiasn 0 1.0
V5 vbiasp 0 4.0
V6 vcascp 0 3.4
V7 vcascn 0 1.5
M0 tail vbiasn 0 0 nch w=80u l=1u
M1 f1 inp tail 0 nch w=80u l=1u
M2 f2 inn tail 0 nch w=80u l=1u
M3 p1 vbiasp VDD VDD pch w=60u l=1u
M4 p2 vbiasp VDD VDD pch w=60u l=1u
M5 f1 vcascp p1 p1 pch w=60u l=1u
M6 f2 vcascp p2 p2 pch w=60u l=1u
M7 c1 vcascn f1 0 nch w=60u l=1u
M8 c2 vcascn f2 0 nch w=60u l=1u
M9 c1 c1 0 0 nch w=60u l=1u
M10 c2 c1 0 0 nch w=60u l=1u
Rload c2 0 100k
Cc c1 c2 1p
.op
.end
