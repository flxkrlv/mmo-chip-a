* 08 - Differential pair with active PMOS load
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
V1 vdd 0 5
V2 inp 0 2.5
V3 inn 0 2.6
V4 vbias 0 1.0
M1 d1 inp tail 0 nch w=40u l=1u
M2 d2 inn tail 0 nch w=40u l=1u
M3 tail vbias 0 0 nch w=40u l=1u
M4 d1 d1 vdd vdd pch w=20u l=1u
M5 d2 d1 vdd vdd pch w=20u l=1u
Rload d2 0 100k
.op
.end
