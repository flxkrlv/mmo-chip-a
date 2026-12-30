* Boosted node and Vref
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 boot 0 8
V3 Vref 0 1.2
M1 out Vref 0 0 nch w=40u l=1u
M2 out boot VDD VDD pch w=40u l=1u
Rload VDD out 50k
Rboot boot nboot 1k
Rnboot nboot VDD 10k
.op
.end
