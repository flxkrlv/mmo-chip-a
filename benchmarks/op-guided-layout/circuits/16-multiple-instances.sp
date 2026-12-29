* 16 - Multiple instances of the same subcircuit
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.subckt inv in out vdd vss
Mp out in vdd vdd pch w=4u l=1u
Mn out in vss vss nch w=2u l=1u
.ends inv
V1 vdd 0 3.3
Vin in 0 0
X1 in n1 vdd 0 inv
X2 n1 n2 vdd 0 inv
X3 n2 n3 vdd 0 inv
X4 n3 out vdd 0 inv
Rload out 0 100k
.op
.end
