#include "../Source/LocalServer.h"
#include <iostream>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#define CHECK(x) do { if(!(x)) throw std::runtime_error(#x); }while(0)
using namespace zi;
static std::string readUntil(Sock fd,std::string marker){
    std::string data;char b[8192];auto until=std::chrono::steady_clock::now()+std::chrono::seconds(4);
    while(std::chrono::steady_clock::now()<until){
        int n=int(::recv(fd,b,sizeof(b),0));if(n==0)break;if(n>0){data.append(b,n);if(data.find(marker)!=std::string::npos)break;}else if(!wouldBlock())break;
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }return data;
}
static Sock get(int port,std::string path,std::string host,std::string extras=""){
    Sock fd=::socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);CHECK(fd!=bad);
    sockaddr_in a{};a.sin_family=AF_INET;a.sin_port=htons(uint16_t(port));a.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    CHECK(::connect(fd,reinterpret_cast<sockaddr*>(&a),sizeof(a))==0);
    std::string req="GET "+path+" HTTP/1.1\r\nHost: "+host+"\r\n"+extras+"\r\n";
    CHECK(sendBytes(fd,req.data(),int(req.size()))==int(req.size()));CHECK(nonblocking(fd));return fd;
}
int main(){
    auto q=std::make_unique<BridgeQueue>();float l[512],r[512];for(int i=0;i<512;i++){l[i]=i*.001f;r[i]=-i*.002f;}
    q->push(l,r,512,48000);Packet p;CHECK(!q->pop(p));
    q->enabled=true;q->push(l,r,512,44100);
    CHECK(q->pop(p)&&p.frames==256&&p.rate==44100&&p.pcm[20]==l[10]&&p.pcm[21]==r[10]);
    CHECK(q->pop(p)&&p.sequence==256&&p.pcm[0]==l[256]&&p.pcm[1]==r[256]);CHECK(!q->pop(p));
    for(int i=0;i<256;i++)q->push(l,r,512,48000);
    CHECK(q->dropped.load()>0);CHECK(l[511]==511*.001f&&r[511]==-511*.002f);q->enabled=false;q->discard();
    LocalServer s(*q,[](const std::string& n)->std::optional<Asset>{if(n=="index.html")return Asset{"hello local","text/plain"};return std::nullopt;});
    CHECK(s.start());auto url=s.url();size_t split=url.find('/',7);auto host=url.substr(7,split-7),path=url.substr(split);
    int port=std::stoi(host.substr(host.find(':')+1));
    Sock fd=get(port,path,host);auto res=readUntil(fd,"hello local");CHECK(res.find("200 OK")!=std::string::npos);CHECK(res.find("hello local")!=std::string::npos);closeSock(fd);
    fd=get(port,path,"other.example");CHECK(readUntil(fd,"Forbidden").find("403")!=std::string::npos);closeSock(fd);
    fd=get(port,"/wrong/pcm",host);CHECK(readUntil(fd,"Not Found").find("404")!=std::string::npos);closeSock(fd);
    fd=get(port,path+"pcm",host,"Origin: https://other.example\r\n");CHECK(readUntil(fd,"Forbidden").find("403")!=std::string::npos);closeSock(fd);
    fd=get(port,path+"pcm",host);CHECK(readUntil(fd,"\r\n\r\n").find("200 OK")!=std::string::npos);CHECK(q->enabled.load());
    // Static assets remain available while capture is running.
    auto second=get(port,path,host);CHECK(readUntil(second,"hello local").find("200 OK")!=std::string::npos);closeSock(second);
    second=get(port,path+"pcm",host);CHECK(readUntil(second,"Conflict").find("409")!=std::string::npos);closeSock(second);
    q->push(l,r,512,48000);auto data=readUntil(fd,"ZIB1");CHECK(data.find("ZIB1")!=std::string::npos);closeSock(fd);
    for(int i=0;i<100&&q->enabled.load();i++)std::this_thread::sleep_for(std::chrono::milliseconds(5));
    CHECK(!q->enabled.load());s.stop();std::cout<<"PASS stereo transparent queue, drop bound, actual HTTP loopback streaming, token, Host/Origin checks, single capture\n";
}
