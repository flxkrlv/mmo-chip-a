* 09 - Common-source amplifier with resistive load
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
V1 vdd 0 5
V2 vin 0 1.2
Rg vin g 1k
M1 out g 0 0 nch w=10u l=1u
Rd vdd out 5k
.op
.end
