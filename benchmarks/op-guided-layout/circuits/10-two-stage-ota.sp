* 10 - Two-stage Miller OTA
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
V1 vdd 0 5
V2 inp 0 2.5
V3 inn 0 2.5
V4 vbias 0 1.0
V5 vbiasp 0 4.0
M0 tail vbias 0 0 nch w=40u l=1u
M1 n1 inn tail 0 nch w=40u l=1u
M2 n2 inp tail 0 nch w=40u l=1u
M3 n1 n1 vdd vdd pch w=20u l=1u
M4 n2 n1 vdd vdd pch w=20u l=1u
M5 out n2 0 0 nch w=40u l=1u
M6 out vbiasp vdd vdd pch w=40u l=1u
Cc n2 out 1p
Rz out nz 200
Cz nz n2 1p
.op
.end
