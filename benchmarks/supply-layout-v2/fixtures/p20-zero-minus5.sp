* 0 / -5 V supply stage
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
VEE VEE 0 -5
Vin inp 0 -2.5
Vbias vbias VEE 1.0
M1 out inp VEE VEE nch w=40u l=1u
Rload 0 out 10k
Rref 0 biasn 20k
M2 biasn biasn VEE VEE nch w=40u l=1u
.op
.end
