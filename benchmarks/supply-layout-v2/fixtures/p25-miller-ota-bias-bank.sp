* Two-stage Miller OTA with 8-output bias mirror bank
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inp 0 2.5
V3 inn 0 2.5
V4 vbiasp 0 4.0
M0 tail vbiasn 0 0 nch w=80u l=1u
M1 n1 inp tail 0 nch w=80u l=1u
M2 n2 inn tail 0 nch w=80u l=1u
M3 n1 n1 VDD VDD pch w=40u l=1u
M4 n2 n1 VDD VDD pch w=40u l=1u
M5 out n2 0 0 nch w=80u l=1u
M6 out vbiasp VDD VDD pch w=80u l=1u
Rz out nz 200
Cz nz n2 1p
Cc n2 out 1p
Rload out 0 100k
Mb vbiasn vbiasn 0 0 nch w=40u l=1u
Rref VDD vbiasn 20k
Mpb0 b0 vbiasp VDD VDD pch w=40u l=1u
Rlb0 b0 0 30k
Mpb1 b1 vbiasp VDD VDD pch w=40u l=1u
Rlb1 b1 0 30k
Mpb2 b2 vbiasp VDD VDD pch w=40u l=1u
Rlb2 b2 0 30k
Mpb3 b3 vbiasp VDD VDD pch w=40u l=1u
Rlb3 b3 0 30k
Mpb4 b4 vbiasp VDD VDD pch w=40u l=1u
Rlb4 b4 0 30k
Mpb5 b5 vbiasp VDD VDD pch w=40u l=1u
Rlb5 b5 0 30k
Mpb6 b6 vbiasp VDD VDD pch w=40u l=1u
Rlb6 b6 0 30k
Mpb7 b7 vbiasp VDD VDD pch w=40u l=1u
Rlb7 b7 0 30k
.op
.end
