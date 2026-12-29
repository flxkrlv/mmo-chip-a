* 05 - PMOS current mirror
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
V1 vdd 0 5
Rref nbias 0 20k
M1 nbias nbias vdd vdd pch w=40u l=1u
M2 out nbias vdd vdd pch w=40u l=1u
Rload out 0 10k
.op
.end
