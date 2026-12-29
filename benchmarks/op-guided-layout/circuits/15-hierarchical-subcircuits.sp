* 15 - Hierarchical schematic with two different subcircuits
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.subckt divider vdd out vss
R1 vdd out 10k
R2 out vss 10k
.ends divider
.subckt inverter in out vdd vss
Mp out in vdd vdd pch w=4u l=1u
Mn out in vss vss nch w=2u l=1u
.ends inverter
V1 vdd 0 3.3
Vin in 0 1.2
Xdiv vdd mid 0 divider
Xinv mid out vdd 0 inverter
Rload out 0 100k
.op
.end
