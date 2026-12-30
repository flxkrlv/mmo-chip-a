* Four-channel matched differential input bank
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inp 0 2.5
V3 inn 0 2.5
V4 vbias 0 1.0
M1_0 tail1 vbias 0 0 nch w=60u l=1u
M1_1 d1_1 inp tail1 0 nch w=60u l=1u
M1_2 d2_1 inn tail1 0 nch w=60u l=1u
M1_3 d1_1 d1_1 VDD VDD pch w=40u l=1u
M1_4 d2_1 d1_1 VDD VDD pch w=40u l=1u
R1out d2_1 0 100k
M2_0 tail2 vbias 0 0 nch w=60u l=1u
M2_1 d1_2 inp tail2 0 nch w=60u l=1u
M2_2 d2_2 inn tail2 0 nch w=60u l=1u
M2_3 d1_2 d1_2 VDD VDD pch w=40u l=1u
M2_4 d2_2 d1_2 VDD VDD pch w=40u l=1u
R2out d2_2 0 100k
M3_0 tail3 vbias 0 0 nch w=60u l=1u
M3_1 d1_3 inp tail3 0 nch w=60u l=1u
M3_2 d2_3 inn tail3 0 nch w=60u l=1u
M3_3 d1_3 d1_3 VDD VDD pch w=40u l=1u
M3_4 d2_3 d1_3 VDD VDD pch w=40u l=1u
R3out d2_3 0 100k
M4_0 tail4 vbias 0 0 nch w=60u l=1u
M4_1 d1_4 inp tail4 0 nch w=60u l=1u
M4_2 d2_4 inn tail4 0 nch w=60u l=1u
M4_3 d1_4 d1_4 VDD VDD pch w=40u l=1u
M4_4 d2_4 d1_4 VDD VDD pch w=40u l=1u
R4out d2_4 0 100k
Mb vbias vbias 0 0 nch w=40u l=1u
Rref VDD vbias 25k
.op
.end
