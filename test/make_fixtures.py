# -*- coding: utf-8 -*-
import os, pathlib
base = pathlib.Path('test/fixtures')
base.mkdir(parents=True, exist_ok=True)
sample = '''姓名,城市,分数,等级,备注
张三,北京,95.5,3,"熟练掌握, ""老手"""
李四,上海,82,1,普通
王五,西安,78.5,2,"第一行
第二行"
赵六,北京,95.5,2,
钱七,广州,100,5," 前后空格 "
孙八,上海,60,1,"a|b"
周九,深圳,,1,空分数
'''
(base/'sample.csv').write_text(sample, encoding='utf-8', newline='')
gbk = '姓名;城市;分数\r\n张三;北京;90\r\n李四;上海;85\r\n王五;西安;95\r\n'
(base/'sample_gbk.csv').write_bytes(gbk.encode('gbk'))
pipe = '''编号||名称||说明
1||苹果||"a||b"
2||香蕉||普通
3||橙子||"含,逗号"
'''
(base/'sample_pipe.csv').write_text(pipe, encoding='utf-8', newline='')
tsv = 'id\tname\tscore\n1\talpha\t10\n2\tbeta\t2\n3\tgamma\t33\n'
(base/'sample_tab.tsv').write_text(tsv, encoding='utf-8', newline='')
utf16 = '名称,数量\r\n甲,1\r\n乙,2\r\n'
(base/'sample_utf16.csv').write_bytes(b'\xff\xfe' + utf16.encode('utf-16-le'))
print('fixtures written:', sorted(os.listdir(base)))
