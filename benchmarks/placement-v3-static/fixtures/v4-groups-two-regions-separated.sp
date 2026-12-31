* v4 independent groups fixture: two islands on shared VDD/GND, no signal bridge
VDD vdd 0 3.3
VA ina 0 1.0
RLA vdd outa 10k
MA outa ina 0 0 nmos1
VB inb 0 1.0
RLB vdd outb 10k
MB outb inb 0 0 nmos1
C1 vdd 0 1p
.model nmos1 nmos level=1 vto=0.7 kp=120u lambda=0.02
.op
.end
