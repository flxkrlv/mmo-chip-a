* 06 - NMOS cascode current mirror
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
V1 vdd 0 5
V2 vcasc 0 1.6
Rref vdd nbias 20k
M1 nbias nbias 0 0 nch w=20u l=1u
M2 nmir nbias 0 0 nch w=20u l=1u
M3 out vcasc nmir 0 nch w=20u l=1u
Rload vdd out 10k
.op
.end
