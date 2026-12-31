* v4 independent groups fixture: same two islands, signal bridge RB connects outa-outb
VDD vdd 0 3.3
VA ina 0 1.0
RLA vdd outa 10k
MA outa ina 0 0 nmos1
VB inb 0 1.0
RLB vdd outb 10k
MB outb inb 0 0 nmos1
RB outa outb 100k
C1 vdd 0 1p
.model nmos1 nmos level=1 vto=0.7 kp=120u lambda=0.02
.op
.end
