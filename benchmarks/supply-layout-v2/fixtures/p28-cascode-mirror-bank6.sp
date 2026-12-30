* PMOS input pair with six-output cascode mirror bank
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inp 0 3.5
V3 inn 0 3.5
V4 vbiasp 0 4.0
V5 vbiasn 0 1.0
V6 vcas 0 2.0
M0 tail vbiasp VDD VDD pch w=80u l=1u
M1 d1 inp tail VDD pch w=80u l=1u
M2 d2 inn tail VDD pch w=80u l=1u
M3 d1 d1 0 0 nch w=40u l=1u
M4 d2 d1 0 0 nch w=40u l=1u
Mb srcb vbiasn 0 0 nch w=40u l=1u
Mbc refc vcas srcb 0 nch w=40u l=1u
Rref VDD refc 20k
Mca0 src0 vbiasn 0 0 nch w=40u l=1u
Mcb0 o0 vcas src0 0 nch w=40u l=1u
Ro0 VDD o0 30k
Mca1 src1 vbiasn 0 0 nch w=40u l=1u
Mcb1 o1 vcas src1 0 nch w=40u l=1u
Ro1 VDD o1 30k
Mca2 src2 vbiasn 0 0 nch w=40u l=1u
Mcb2 o2 vcas src2 0 nch w=40u l=1u
Ro2 VDD o2 30k
Mca3 src3 vbiasn 0 0 nch w=40u l=1u
Mcb3 o3 vcas src3 0 nch w=40u l=1u
Ro3 VDD o3 30k
Mca4 src4 vbiasn 0 0 nch w=40u l=1u
Mcb4 o4 vcas src4 0 nch w=40u l=1u
Ro4 VDD o4 30k
Mca5 src5 vbiasn 0 0 nch w=40u l=1u
Mcb5 o5 vcas src5 0 nch w=40u l=1u
Ro5 VDD o5 30k
.op
.end
