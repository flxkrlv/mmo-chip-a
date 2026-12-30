* Fully differential OTA with CMFB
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
V6 vcm 0 2.5
M0 tail vbiasn 0 0 nch w=80u l=1u
M1 outp inp tail 0 nch w=80u l=1u
M2 outn inn tail 0 nch w=80u l=1u
M3 p1 vbiasp VDD VDD pch w=60u l=1u
M4 p2 vbiasp VDD VDD pch w=60u l=1u
M5 outp p1 0 0 nch w=80u l=1u
M6 outn p2 0 0 nch w=80u l=1u
R1 outp cm 100k
R2 outn cm 100k
R3 cm 0 200k
Cc1 outp com 2p
Cc2 outn com 2p
M10 com vcm cm 0 nch w=40u l=1u
M11 p1 com VDD VDD pch w=40u l=1u
M12 p2 com VDD VDD pch w=40u l=1u
M13 cm vbiasn 0 0 nch w=40u l=1u
.op
.end
