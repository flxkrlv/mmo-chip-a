* 13 - Two supply domains
* 1.8 V bias dividers drive two NMOS stages powered from 3.3 V.
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
V1 vdd1 0 1.8
V2 vdd2 0 3.3
R1 vdd1 a 10k
R2 a 0 10k
R3 vdd1 b 15k
R4 b 0 5k
M1 out1 a 0 0 nch w=100u l=1u
Rd1 vdd2 out1 5k
M2 out2 b 0 0 nch w=50u l=1u
Rd2 vdd2 out2 5k
.op
.end
