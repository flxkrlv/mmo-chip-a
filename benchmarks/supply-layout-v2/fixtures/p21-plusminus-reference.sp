* Plus/minus supply with separate GND reference
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
VDD VDD 0 2.5
VSS VSS 0 -2.5
Vg GND 0 0
Vin inp GND 0
Vbias vbias VSS 0.8
M0 tail vbias VSS VSS nch w=80u l=1u
M1 d1 inp tail VSS nch w=80u l=1u
M2 d2 GND tail VSS nch w=80u l=1u
M3 d1 d2 VDD VDD pch w=40u l=1u
M4 d2 d1 VDD VDD pch w=40u l=1u
Rload d2 GND 100k
.op
.end
