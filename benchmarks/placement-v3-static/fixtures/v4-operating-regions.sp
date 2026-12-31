* v4 operating-region gallery fixture (explicit models, real DC OP deck)
* NMOS: saturation (M1), linear (M2), cutoff (M3)
VM1 nd1 0 2.0
VM2 ng1 0 1.2
M1 nd1 ng1 0 0 nmos1
VM3 nd2 0 0.2
VM4 ng2 0 1.2
M2 nd2 ng2 0 0 nmos1
VM5 nd3 0 2.0
VM6 ng3 0 0
M3 nd3 ng3 0 0 nmos1
* PMOS: saturation (M4), linear (M5), cutoff (M6)
VP1 ndp1 0 -2.0
VP2 ngp1 0 -1.2
M4 ndp1 ngp1 0 0 pmos1
VP3 ndp2 0 -0.2
VP4 ngp2 0 -1.2
M5 ndp2 ngp2 0 0 pmos1
VP5 ndp3 0 -2.0
VP6 ngp3 0 0
M6 ndp3 ngp3 0 0 pmos1
* NPN: cutoff (Q1), forward active (Q2), saturation (Q3), reverse active (Q4)
VQ1 vc1 0 5
VQ2 vb1 0 -0.5
Q1 vc1 vb1 0 npn1
VQ3 vc2 0 5
VQ4 vb2 0 0.7
Q2 vc2 vb2 0 npn1
VQ5 vc3 0 0.2
VQ6 vb3 0 0.8
Q3 vc3 vb3 0 npn1
VQ7 ve4 0 0.7
VQ8 vb4 0 0
VQ9 vc4 0 -0.7
Q4 vc4 vb4 ve4 npn1
* PNP: cutoff (Q5), forward active (Q6), saturation (Q7), reverse active (Q8)
VPQ1 vc5 0 -5
VPQ2 vb5 0 0.5
Q5 vc5 vb5 0 pnp1
VPQ3 ve6 0 5
VPQ4 vb6 0 4.3
VPQ5 vc6 0 0
Q6 vc6 vb6 ve6 pnp1
VPQ6 ve7 0 5
VPQ7 vb7 0 4.2
VPQ8 vc7 0 4.8
Q7 vc7 vb7 ve7 pnp1
VPQ9 vc8 0 5
VPQ10 vb8 0 4.3
VPQ11 ve8 0 0
Q8 vc8 vb8 ve8 pnp1
.model nmos1 nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pmos1 pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn1 npn level=1 is=1e-15 bf=100 br=2
.model pnp1 pnp level=1 is=1e-15 bf=100 br=2
.op
.end
